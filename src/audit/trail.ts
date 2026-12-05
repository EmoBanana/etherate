import { verifyMessage } from "viem";
import { buildScenarios, MARKET_PATHS } from "../agent/scenarios.js";
import { restoreSnapshot, type SnapshotRecord } from "../agent/snapshot.js";
import type { Network } from "../core/assets.js";
import { canonical, decode } from "../core/codec.js";
import type { Executor } from "../core/executor.js";
import { planHash } from "../core/hash.js";
import { preflight } from "../core/preflight.js";
import type { Toolset } from "../core/toolset.js";
import type { Card } from "../core/types.js";
import { mirrorTxId } from "../hedera/ids.js";
import type { MirrorNode } from "../hedera/mirror.js";
import { signingMessage } from "../jobs/service.js";
import { sealVote, tally, type SeatResult, type Vote } from "../jury/jury.js";

export interface TrailMessage {
  seq: number;
  /** Consensus time, ISO. */
  at: string;
  type: string;
  body: Record<string, unknown>;
}

interface RawMessage {
  consensus_timestamp: string;
  message: string;
  sequence_number: number;
  chunk_info?: { initial_transaction_id?: { account_id?: string; transaction_valid_start?: string; nonce?: number }; number?: number; total?: number } | null;
}

const consensusIso = (ts: string) => new Date(Number(ts.split(".")[0]) * 1000 + Math.floor(Number(`0.${ts.split(".")[1] ?? "0"}`) * 1000)).toISOString();

/** Every message on a topic, with chunked messages joined back together. */
export async function readTopic(mirror: MirrorNode, topicId: string, opts: { since?: string } = {}): Promise<TrailMessage[]> {
  const raw: RawMessage[] = [];
  let path: string | null = `/api/v1/topics/${topicId}/messages?limit=100&order=asc${opts.since ? `&timestamp=gte:${opts.since}` : ""}`;
  while (path) {
    const page: { messages?: RawMessage[]; links?: { next?: string | null } } = await mirror.get(path);
    raw.push(...(page.messages ?? []));
    path = page.links?.next ?? null;
  }
  const chunks = new Map<string, RawMessage[]>();
  const out: TrailMessage[] = [];
  const push = (parts: RawMessage[]) => {
    const last = parts[parts.length - 1]!;
    const text = Buffer.concat(parts.map((p) => Buffer.from(p.message, "base64"))).toString("utf8");
    try {
      const body = decode(text) as Record<string, unknown>;
      out.push({ seq: last.sequence_number, at: consensusIso(last.consensus_timestamp), type: String(body.type ?? ""), body });
    } catch {
      /* not ours */
    }
  };
  for (const m of raw) {
    const c = m.chunk_info;
    if (!c || !c.total || c.total <= 1) {
      push([m]);
      continue;
    }
    const id = `${c.initial_transaction_id?.account_id}-${c.initial_transaction_id?.transaction_valid_start}-${c.initial_transaction_id?.nonce ?? 0}`;
    const parts = chunks.get(id) ?? [];
    parts.push(m);
    chunks.set(id, parts);
    if (parts.length === c.total) {
      parts.sort((a, b) => (a.chunk_info?.number ?? 0) - (b.chunk_info?.number ?? 0));
      push(parts);
      chunks.delete(id);
    }
  }
  return out.sort((a, b) => a.seq - b.seq);
}

export interface Check {
  name: string;
  ok: boolean;
  detail: string;
}

const first = (t: TrailMessage[], type: string) => t.find((m) => m.type === type);

/**
 * Check a job's trail from the public record alone: the plan hash, the sealed
 * jury votes and their tally, the owner's signature, and every transaction.
 * With `replay`, also rebuild the dry runs from the logged snapshot and
 * compare the bounds with the signed ones.
 */
export async function verifyJob(
  trail: TrailMessage[],
  job: string,
  opts: { network?: Network; mirror?: MirrorNode; replay?: { executor: Executor; toolset: Toolset } } = {},
): Promise<Check[]> {
  const t = trail.filter((m) => m.body.job === job);
  const checks: Check[] = [];
  const check = (name: string, ok: boolean, detail: string) => checks.push({ name, ok, detail });
  if (t.length === 0) return [{ name: "trail", ok: false, detail: `no messages for job ${job}` }];
  check("trail", true, `${t.length} messages, sequence ${t[0]!.seq} to ${t[t.length - 1]!.seq}`);

  const created = first(t, "job.created");
  const ready = first(t, "plan.ready");
  const network = (created?.body.network as Network | undefined) ?? opts.network ?? "hedera:testnet";
  if (!created || !ready) {
    check("plan", false, "the trail has no job.created or plan.ready");
    return checks;
  }
  const goal = String(created.body.goal);
  const code = String(ready.body.code);
  const hash = planHash(goal, code);
  check("plan hash", hash === ready.body.planHash, hash === ready.body.planHash ? `${hash} is the hash of the goal and the logged program` : `logged ${String(ready.body.planHash)}, recomputed ${hash}`);

  // Sealed votes: each reveal matches its commit, and no reveal came before every commit was in.
  const kinds = new Map<string, TrailMessage[]>();
  for (const m of t.filter((x) => x.type.startsWith("jury."))) {
    const k = `${m.body.kind}|${m.body.subject}`;
    kinds.set(k, [...(kinds.get(k) ?? []), m]);
  }
  for (const [k, ms] of kinds) {
    const [kind, subject] = k.split("|") as ["plan" | "work", string];
    const commits = ms.filter((m) => m.type === "jury.commit");
    const reveals = ms.filter((m) => m.type === "jury.reveal");
    const unavailable = ms.filter((m) => m.type === "jury.unavailable");
    const firstReveal = Math.min(...reveals.map((r) => r.seq), Infinity);
    const sealed = commits.every((c) => c.seq < firstReveal);
    const matched = reveals.every((r) => {
      const c = commits.find((x) => x.body.seat === r.body.seat);
      return c && c.body.commit === r.body.commit && sealVote({ kind, subject, seat: String(r.body.seat), vote: r.body.vote as Vote, salt: String(r.body.salt) }) === r.body.commit;
    });
    check(`${kind} check votes`, sealed && matched, `${reveals.length} revealed, ${unavailable.length} unavailable; ${matched ? "every reveal matches its sealed commit" : "a reveal does not match its commit"}; ${sealed ? "all commits came before any reveal" : "a vote was revealed before every commit was in"}`);
    const verdict = ms.find((m) => m.type === "jury.verdict");
    if (verdict) {
      const seats: SeatResult[] = [
        ...reveals.map((r) => ({ seat: String(r.body.seat), family: "", model: "", status: "voted" as const, vote: r.body.vote as Vote })),
        ...unavailable.map((u) => ({ seat: String(u.body.seat), family: "", model: "", status: "unavailable" as const })),
      ];
      const recount = tally(kind, subject, seats);
      check(`${kind} check tally`, recount.outcome === verdict.body.outcome, `recounted ${recount.outcome}; logged ${String(verdict.body.outcome)}`);
    }
  }

  const card = first(t, "card.ready");
  const signed = first(t, "job.signed");
  if (card && signed) {
    if (signed.body.by === "owner") {
      const message = signingMessage({
        id: job,
        network,
        lines: card.body.card as string[],
        jury: card.body.jury as string | undefined,
        planHash: String(card.body.planHash),
        expiresAt: String(card.body.expiresAt),
      });
      let ok = false;
      try {
        ok = await verifyMessage({ address: signed.body.owner as `0x${string}`, message, signature: signed.body.signature as `0x${string}` });
      } catch {
        ok = false;
      }
      const inTime = signed.at <= String(card.body.expiresAt);
      check("owner signature", ok && inTime && card.body.planHash === hash, `${ok ? `signed by ${String(signed.body.owner)}` : "does not verify"}${inTime ? "" : ", after the card expired"}${card.body.planHash === hash ? "" : ", over a different plan"}`);
    } else {
      check("approval", true, "approved in the terminal by the agent's operator (no wallet signature)");
    }
  }

  // Every write that went through is a real, successful Hedera transaction.
  const txs = [
    ...t.filter((m) => m.type === "step" && m.body.txId).map((m) => ({ what: String(m.body.label), txId: String(m.body.txId) })),
    ...t.filter((m) => m.type === "settlement.done").map((m) => ({ what: "settlement", txId: String(m.body.txId) })),
    ...t.filter((m) => m.type === "fee.paid" && m.body.txId).map((m) => ({ what: `${String(m.body.kind)} check fee`, txId: String(m.body.txId) })),
  ];
  if (opts.mirror && txs.length) {
    const results = await Promise.all(
      txs.map(async (x) => {
        try {
          const r = await opts.mirror!.get<{ transactions?: { result?: string }[] }>(`/api/v1/transactions/${mirrorTxId(x.txId)}`);
          return { ...x, result: r.transactions?.[0]?.result ?? "not found" };
        } catch {
          return { ...x, result: "not found" };
        }
      }),
    );
    const bad = results.filter((r) => r.result !== "SUCCESS");
    check("transactions", bad.length === 0, bad.length ? bad.map((b) => `${b.what}: ${b.result}`).join("; ") : `${results.length} transaction(s) succeeded on Hedera`);
  }
  const refused = t.filter((m) => m.type === "step" && m.body.status === "refused");
  if (refused.length) check("guard", true, `${refused.length} write(s) refused for leaving the signed card: ${refused.map((r) => String(r.body.label)).join("; ")}`);

  if (opts.replay) {
    const snap = first(t, "snapshot");
    if (!snap) {
      check("replay", false, "no snapshot on the trail to rebuild the dry runs from");
    } else {
      const names = (snap.body.paths as string[] | undefined) ?? MARKET_PATHS.map((p) => p.name);
      const paths = MARKET_PATHS.filter((p) => names.includes(p.name));
      const scenarios = buildScenarios(restoreSnapshot(snap.body as unknown as SnapshotRecord, network), paths);
      try {
        const { card: again } = await preflight({ executor: opts.replay.executor, toolset: opts.replay.toolset, goal, code, scenarios });
        const signedBounds = ready.body.bounds as Card | undefined;
        const same = (c: Card | undefined) =>
          c && canonical([c.maxOut, c.minIn, c.recipients, c.maxDurationMs ?? 0]) === canonical([again.maxOut, again.minIn, again.recipients, again.maxDurationMs ?? 0]);
        check("replay", Boolean(same(signedBounds)), same(signedBounds) ? `rebuilt ${scenarios.length} dry runs from the logged snapshot; the bounds match the signed card` : "the rebuilt bounds differ from the signed card");
      } catch (err) {
        check("replay", false, `the dry run did not rebuild: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }
  return checks;
}
