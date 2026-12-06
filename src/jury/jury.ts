import { randomBytes } from "node:crypto";
import { openAiCompatible, type ChatMessage, type ChatModel, type ModelConfig } from "../agent/models.js";
import type { AuditLog } from "../audit/log.js";
import { canonical } from "../core/codec.js";
import { sha256 } from "../core/hash.js";
import { PLAN_SYSTEM, WORK_SYSTEM, planUser, workUser } from "./prompts.js";

export type Ballot = "pass" | "fail" | "unsure";

export interface Vote {
  verdict: Ballot;
  confidence: number;
  reason: string;
}

export interface Seat {
  id: string;
  family: string;
  model: string;
  chat: ChatModel;
}

export interface SeatResult {
  seat: string;
  family: string;
  model: string;
  status: "voted" | "unavailable";
  vote?: Vote;
  /** sha256 of the sealed vote, published before any vote is revealed. */
  commit?: string;
  salt?: string;
  error?: string;
}

export interface Verdict {
  kind: "plan" | "work";
  subject: string;
  outcome: "pass" | "fail" | "split" | "insufficient";
  summary: string;
  seats: SeatResult[];
}

const SYNONYMS: Record<string, Ballot> = { pass: "pass", yes: "pass", approve: "pass", fail: "fail", no: "fail", reject: "fail", unsure: "unsure", uncertain: "unsure", abstain: "unsure" };

/** The last top-level JSON object in a text: reasoning models (MiniMax) may write prose, or code with braces, before the vote. */
function lastJsonObject(text: string): Record<string, unknown> | undefined {
  let found: Record<string, unknown> | undefined;
  let foundEnd = -1;
  for (let start = text.indexOf("{"); start >= 0; start = text.indexOf("{", start + 1)) {
    const end = closingBrace(text, start);
    if (end <= foundEnd) continue; // never closes, or lies inside an object already found
    try {
      const o: unknown = JSON.parse(text.slice(start, end + 1));
      if (o && typeof o === "object" && !Array.isArray(o)) {
        found = o as Record<string, unknown>;
        foundEnd = end;
      }
    } catch {
      // prose or code, not JSON
    }
  }
  return found;
}

/** Where the object opening at start closes, skipping braces inside strings; -1 if it never does. */
function closingBrace(text: string, start: number): number {
  let depth = 0;
  let inString = false;
  for (let i = start; i < text.length; i++) {
    const c = text[i];
    if (inString) {
      if (c === "\\") i++;
      else if (c === '"') inString = false;
    } else if (c === '"') inString = true;
    else if (c === "{") depth++;
    else if (c === "}" && --depth === 0) return i;
  }
  return -1;
}

/** Read a juror's reply. Tolerates code fences, thinking blocks and prose around the vote; rejects anything else. */
export function parseVote(text: string): Vote {
  const cleaned = text.replace(/<think>[\s\S]*?<\/think>/gi, "");
  if (!/\{[\s\S]*\}/.test(cleaned)) throw new Error("the reply has no JSON object");
  const o = lastJsonObject(cleaned);
  if (!o) throw new Error("the reply's JSON does not parse");
  const verdict = SYNONYMS[String(o.verdict ?? "").trim().toLowerCase()];
  if (!verdict) throw new Error(`verdict must be pass, fail or unsure, got ${JSON.stringify(o.verdict)}`);
  let confidence = typeof o.confidence === "number" ? o.confidence : Number(o.confidence);
  if (!Number.isFinite(confidence)) confidence = 0.5;
  if (confidence > 1 && confidence <= 100) confidence /= 100;
  confidence = Math.max(0, Math.min(1, confidence));
  const reason = typeof o.reason === "string" ? o.reason.trim().slice(0, 300) : "";
  if (!reason) throw new Error("reason must be a non-empty sentence");
  return { verdict, confidence: Math.round(confidence * 100) / 100, reason };
}

/** The sealed form of a vote: anyone can check a reveal against it. */
export function sealVote(args: { kind: string; subject: string; seat: string; vote: Vote; salt: string }): string {
  return sha256(canonical(args));
}

const FAMILIES: [RegExp, string][] = [
  [/deepseek/i, "deepseek"],
  [/kimi|moonshot/i, "moonshot"],
  [/minimax/i, "minimax"],
  [/gemma|gemini/i, "google"],
  [/gpt|o\d-|openai/i, "openai"],
  [/qwen/i, "alibaba"],
  [/llama/i, "meta"],
  [/mistral|mixtral|ministral/i, "mistral"],
  [/claude/i, "anthropic"],
  [/glm/i, "zhipu"],
];

export function familyOf(model: string): string {
  return FAMILIES.find(([re]) => re.test(model))?.[1] ?? "unknown";
}

/** Warnings when the jury is not independent of the planner or of itself. */
export function independenceWarnings(planner: ModelConfig | undefined, jurors: ModelConfig[]): string[] {
  const w: string[] = [];
  const fam = (m: ModelConfig) => m.family ?? familyOf(m.model);
  if (planner) {
    for (const j of jurors) {
      if (j.model === planner.model) w.push(`juror ${j.model} is the planner's own model; it will tend to agree with itself`);
      else if (fam(j) === fam(planner) && fam(j) !== "unknown") w.push(`juror ${j.model} is from the planner's family (${fam(j)})`);
    }
  }
  const seen = new Map<string, string>();
  for (const j of jurors) {
    const f = fam(j);
    if (f !== "unknown" && seen.has(f)) w.push(`jurors ${seen.get(f)} and ${j.model} are both from ${f}`);
    seen.set(f, j.model);
  }
  return w;
}

/**
 * Three jurors from different model families, asked in parallel. Each vote
 * is sealed (hashed with a salt) and published as soon as it arrives; only
 * when every seat has voted or dropped out are the votes revealed. Jurors
 * never see each other's votes, and the record shows none changed after.
 */
export class Jury {
  constructor(
    readonly seats: Seat[],
    private log: AuditLog,
    private opts: { retries?: number } = {},
  ) {
    if (seats.length === 0) throw new Error("a jury needs at least one seat");
  }

  planCheck(args: { goal: string; planHash: string; card: string[]; writes: string[]; code: string }): Promise<Verdict> {
    return this.convene("plan", args.planHash, [
      { role: "system", content: PLAN_SYSTEM },
      { role: "user", content: planUser(args) },
    ]);
  }

  workCheck(args: { seller: string; service: string; promised: string; question: string; input?: unknown; answer: unknown }): Promise<Verdict> {
    const subject = sha256(canonical({ seller: args.seller, question: args.question, input: args.input ?? null, answer: args.answer ?? null }));
    return this.convene("work", subject, [
      { role: "system", content: WORK_SYSTEM },
      { role: "user", content: workUser(args) },
    ]);
  }

  private async ask(seat: Seat, messages: ChatMessage[]): Promise<Vote> {
    const tries = 1 + (this.opts.retries ?? 2);
    const convo = [...messages];
    let last = "";
    for (let i = 0; i < tries; i++) {
      const reply = await seat.chat(convo, { json: true, temperature: 0 });
      try {
        return parseVote(reply);
      } catch (err) {
        last = (err as Error).message;
        convo.push({ role: "assistant", content: reply }, { role: "user", content: `That reply could not be read: ${last}. Reply with the JSON object only.` });
      }
    }
    throw new Error(`no readable vote after ${tries} tries: ${last}`);
  }

  private async convene(kind: "plan" | "work", subject: string, messages: ChatMessage[]): Promise<Verdict> {
    const results: SeatResult[] = await Promise.all(
      this.seats.map(async (seat): Promise<SeatResult> => {
        const base = { seat: seat.id, family: seat.family, model: seat.model };
        try {
          const vote = await this.ask(seat, messages);
          const salt = randomBytes(16).toString("hex");
          const commit = sealVote({ kind, subject, seat: seat.id, vote, salt });
          await this.log.append("jury.commit", { kind, subject, seat: seat.id, model: seat.model, commit });
          return { ...base, status: "voted", vote, commit, salt };
        } catch (err) {
          return { ...base, status: "unavailable", error: err instanceof Error ? err.message : String(err) };
        }
      }),
    );
    for (const r of results) {
      if (r.status === "voted") await this.log.append("jury.reveal", { kind, subject, seat: r.seat, vote: r.vote, salt: r.salt, commit: r.commit });
      else await this.log.append("jury.unavailable", { kind, subject, seat: r.seat, error: r.error });
    }
    const verdict = tally(kind, subject, results);
    await this.log.append("jury.verdict", { kind, subject, outcome: verdict.outcome, summary: verdict.summary });
    return verdict;
  }
}

export function tally(kind: "plan" | "work", subject: string, seats: SeatResult[]): Verdict {
  const voted = seats.filter((s) => s.status === "voted");
  const n = voted.length;
  const total = seats.length;
  const pass = voted.filter((s) => s.vote!.verdict === "pass").length;
  const fail = voted.filter((s) => s.vote!.verdict === "fail").length;
  const missing = total - n;
  const tail = missing ? `; ${missing} unavailable` : "";
  const claim = kind === "plan" ? "this matches your goal" : "the answer delivers what was asked";
  let outcome: Verdict["outcome"];
  let summary: string;
  if (n < Math.min(2, total)) {
    outcome = "insufficient";
    summary = `Jury: not enough jurors answered (${n} of ${total})`;
  } else if (pass === n) {
    outcome = "pass";
    summary = `Jury: ${pass} of ${n} say ${claim}${tail}`;
  } else if (fail > n / 2) {
    outcome = "fail";
    summary = `Jury: ${fail} of ${n} say ${kind === "plan" ? "this does not match your goal" : "the answer does not deliver"}${tail}`;
  } else {
    outcome = "split";
    const unsure = n - pass - fail;
    const others = [fail ? `${fail} ${fail === 1 ? "disagrees" : "disagree"}` : "", unsure ? `${unsure} not sure` : ""].filter(Boolean).join(", ");
    summary = `Jury: ${pass} of ${n} say ${claim}; ${others}${tail}`;
  }
  return { kind, subject, outcome, summary, seats };
}

/** Seats from model configs, one per juror. */
export function seatsFrom(configs: ModelConfig[], make: (c: ModelConfig) => ChatModel = openAiCompatible): Seat[] {
  return configs.map((c, i) => ({ id: `juror-${i + 1}`, family: c.family ?? familyOf(c.model), model: c.model, chat: make(c) }));
}
