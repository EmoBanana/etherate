import { formatAmount } from "./assets.js";
import type { Asset, Card, Effect } from "./types.js";

export interface Totals {
  out: Record<Asset, bigint>;
  in: Record<Asset, bigint>;
  recipients: Record<string, Record<Asset, bigint>>;
}

const add = (m: Record<string, bigint>, k: string, v: bigint) => {
  m[k] = (m[k] ?? 0n) + v;
};

/** Net outcome of one run's effects. */
export function totals(effects: Effect[]): Totals {
  const t: Totals = { out: {}, in: {}, recipients: {} };
  for (const e of effects) {
    for (const o of e.out) {
      if (o.amount < 0n) throw new Error(`${e.tool} declared a negative amount`);
      add(t.out, o.asset, o.amount);
      add((t.recipients[o.to] ??= {}), o.asset, o.amount);
    }
    for (const i of e.in) {
      if (i.amount < 0n) throw new Error(`${e.tool} declared a negative amount`);
      add(t.in, i.asset, i.amount);
    }
  }
  return t;
}

const maxInto = (into: Record<Asset, bigint>, from: Record<Asset, bigint>) => {
  for (const [k, v] of Object.entries(from)) if (v > (into[k] ?? 0n)) into[k] = v;
};

/**
 * Worst case across dry runs: the most that could leave, the most each
 * recipient could get, and the least that is guaranteed to arrive.
 */
export function worstCase(goal: string, planHash: string, runs: { scenario: string; effects: Effect[]; elapsedMs?: number }[]): Card {
  if (runs.length === 0) throw new Error("need at least one dry run");
  const all = runs.map((r) => totals(r.effects));
  const card: Card = { goal, planHash, maxOut: {}, minIn: {}, recipients: {}, scenarios: runs.map((r) => r.scenario) };
  for (const t of all) {
    maxInto(card.maxOut, t.out);
    for (const [to, m] of Object.entries(t.recipients)) maxInto((card.recipients[to] ??= {}), m);
  }
  const inAssets = new Set(all.flatMap((t) => Object.keys(t.in)));
  for (const a of inAssets) {
    card.minIn[a] = all.map((t) => t.in[a] ?? 0n).reduce((x, y) => (y < x ? y : x));
  }
  const longest = Math.max(0, ...runs.map((r) => r.elapsedMs ?? 0));
  if (longest > 0) card.maxDurationMs = longest;
  return card;
}

const list = (m: Record<Asset, bigint>) =>
  Object.entries(m)
    .filter(([, v]) => v > 0n)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([a, v]) => formatAmount(a, v))
    .join(", ") || "nothing";

/** "45 s", "12 min", "1 h 30 min". */
export function duration(ms: number): string {
  const s = Math.ceil(ms / 1000);
  if (s < 90) return `${s} s`;
  const m = Math.ceil(s / 60);
  if (m < 90) return `${m} min`;
  const h = Math.floor(m / 60);
  return m % 60 ? `${h} h ${m % 60} min` : `${h} h`;
}

/** How long past its signed duration a live run may go before it is stopped. */
export function liveDeadlineMs(card: Card): number {
  const d = card.maxDurationMs ?? 0;
  return Math.max(15 * 60_000, Math.ceil(d * 1.2) + 5 * 60_000);
}

/** The lines the owner actually reads before signing. */
export function cardLines(card: Card, name: (recipient: string) => string = (r) => r): string[] {
  const recipients = Object.keys(card.recipients).sort().map(name);
  const lines = [
    `Goal: ${card.goal}`,
    `At most leaves: ${list(card.maxOut)}`,
    `At least arrives: ${list(card.minIn)}`,
    `Paid only to: ${recipients.length ? recipients.join(", ") : "nobody"}`,
  ];
  if (card.maxDurationMs) lines.push(`Runs for at most: ${duration(card.maxDurationMs)}`);
  return lines;
}

export function renderCard(card: Card, name?: (recipient: string) => string): string {
  return cardLines(card, name).join("\n");
}
