import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { randomUUID } from "node:crypto";
import type { Candle } from "../demo/prices.js";

/** A paid answer whose prediction can be checked once its horizon has passed. */
export interface AnswerRecord {
  id: string;
  seller: string;
  job?: string;
  /** When the answer was bought (ms). */
  at: number;
  answer: unknown;
  horizonMinutes: number;
  kind: "forecast" | "volatility";
  /** 0 (wrong) to 1 (right), once scored. */
  score?: number;
  scoredAt?: number;
  detail?: string;
}

export interface TrackSummary {
  seller: string;
  answers: number;
  scored: number;
  /** Mean score of scored answers, or null before any are scored. */
  score: number | null;
  recent: number[];
}

const obj = (x: unknown) => (x && typeof x === "object" ? (x as Record<string, unknown>) : {});
const num = (x: unknown) => (typeof x === "number" && Number.isFinite(x) ? x : undefined);

/** Which predictions an answer makes, from its shape. Unknown shapes are not measurable. */
export function measurableKind(answer: unknown): { kind: AnswerRecord["kind"]; horizonMinutes: number } | null {
  const a = obj(answer);
  const horizon = num(a.horizonMinutes);
  if (!horizon || horizon <= 0) return null;
  if (typeof a.direction === "string" && num(a.price) && num(a.low) !== undefined && num(a.high) !== undefined) return { kind: "forecast", horizonMinutes: horizon };
  if (num(a.horizonPct) !== undefined) return { kind: "volatility", horizonMinutes: horizon };
  return null;
}

function closeAt(candles: Candle[], ms: number): number | undefined {
  const minute = Math.floor(ms / 60_000) * 60;
  let best: Candle | undefined;
  for (const c of candles) if (c.t <= minute && (!best || c.t > best.t)) best = c;
  return best && minute - best.t <= 180 ? best.c : undefined;
}

/** Score one answer against what the market did over its horizon. */
export function scoreAnswer(r: AnswerRecord, candles: Candle[]): { score: number; detail: string } | null {
  const end = r.at + r.horizonMinutes * 60_000;
  const p0 = closeAt(candles, r.at);
  const p1 = closeAt(candles, end);
  if (p0 === undefined || p1 === undefined) return null;
  const a = obj(r.answer);
  if (r.kind === "forecast") {
    const low = num(a.low) ?? 0;
    const high = num(a.high) ?? Infinity;
    const inRange = p1 >= low && p1 <= high;
    const change = (p1 - p0) / p0;
    const direction = a.direction === "up" ? change > 0 : a.direction === "down" ? change < 0 : inRange;
    const score = (direction ? 0.5 : 0) + (inRange ? 0.5 : 0);
    return { score, detail: `price ${p0.toFixed(5)} -> ${p1.toFixed(5)} (${(change * 100).toFixed(2)}%); said ${String(a.direction)} in ${low.toFixed(5)}..${high.toFixed(5)}` };
  }
  // Volatility: realized move over the horizon against the predicted one-sigma move.
  const window = candles.filter((c) => c.t * 1000 >= r.at && c.t * 1000 <= end);
  if (window.length < 3) return null;
  const rets = window.slice(1).map((c, i) => Math.log(c.c / window[i]!.c));
  const mean = rets.reduce((x, y) => x + y, 0) / rets.length;
  const sd = Math.sqrt(rets.reduce((x, y) => x + (y - mean) ** 2, 0) / Math.max(1, rets.length - 1));
  const realized = sd * Math.sqrt(r.horizonMinutes) * 100;
  const predicted = num(a.horizonPct) ?? 0;
  const score = Math.max(0, 1 - Math.abs(realized - predicted) / Math.max(realized, predicted, 1e-9));
  return { score, detail: `realized ${realized.toFixed(3)}% over ${r.horizonMinutes} min; predicted ${predicted.toFixed(3)}%` };
}

/**
 * Sellers' track records: every measurable answer is kept and scored against
 * the market once its horizon passes. Plans can read a seller's record and
 * weight its answers by it.
 */
export class TrackRecord {
  private records: AnswerRecord[] = [];

  constructor(private path?: string) {
    if (path && existsSync(path)) this.records = JSON.parse(readFileSync(path, "utf8")) as AnswerRecord[];
  }

  private save() {
    if (!this.path) return;
    mkdirSync(dirname(this.path), { recursive: true });
    writeFileSync(this.path, JSON.stringify(this.records, null, 1));
  }

  /** Keep an answer if it makes a checkable prediction. Returns the record, or null if not measurable. */
  add(seller: string, answer: unknown, at = Date.now(), job?: string): AnswerRecord | null {
    const m = measurableKind(answer);
    if (!m) return null;
    const r: AnswerRecord = { id: randomUUID(), seller, job, at, answer, ...m };
    this.records.push(r);
    this.save();
    return r;
  }

  due(now = Date.now()): AnswerRecord[] {
    return this.records.filter((r) => r.score === undefined && r.at + r.horizonMinutes * 60_000 + 60_000 <= now);
  }

  /** Score every answer whose horizon has passed, given recent candles. Returns those scored now. */
  scoreDue(candles: Candle[], now = Date.now()): AnswerRecord[] {
    const done: AnswerRecord[] = [];
    for (const r of this.due(now)) {
      const s = scoreAnswer(r, candles);
      if (!s) {
        // Too old to score from the candles at hand: drop it from the queue.
        if (now - r.at > 5 * 3_600_000) Object.assign(r, { score: undefined, scoredAt: now, detail: "too old to score" });
        continue;
      }
      Object.assign(r, { score: Math.round(s.score * 100) / 100, scoredAt: now, detail: s.detail });
      done.push(r);
    }
    if (done.length) this.save();
    return done;
  }

  summary(seller: string): TrackSummary {
    const mine = this.records.filter((r) => r.seller === seller);
    const scored = mine.filter((r) => r.score !== undefined);
    const mean = scored.length ? scored.reduce((x, r) => x + r.score!, 0) / scored.length : null;
    return {
      seller,
      answers: mine.length,
      scored: scored.length,
      score: mean === null ? null : Math.round(mean * 100) / 100,
      recent: scored.slice(-10).map((r) => r.score!),
    };
  }

  get(id: string): AnswerRecord | undefined {
    return this.records.find((r) => r.id === id);
  }

  all(): readonly AnswerRecord[] {
    return this.records;
  }
}
