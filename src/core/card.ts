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
export function worstCase(goal: string, planHash: string, runs: { scenario: string; effects: Effect[] }[]): Card {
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
  return card;
}

const list = (m: Record<Asset, bigint>) =>
  Object.entries(m)
    .filter(([, v]) => v > 0n)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([a, v]) => formatAmount(a, v))
    .join(", ") || "nothing";

/** The lines the owner actually reads before signing. */
export function cardLines(card: Card, name: (recipient: string) => string = (r) => r): string[] {
  const recipients = Object.keys(card.recipients).sort().map(name);
  return [
    `Goal: ${card.goal}`,
    `At most leaves: ${list(card.maxOut)}`,
    `At least arrives: ${list(card.minIn)}`,
    `Paid only to: ${recipients.length ? recipients.join(", ") : "nobody"}`,
  ];
}

export function renderCard(card: Card, name?: (recipient: string) => string): string {
  return cardLines(card, name).join("\n");
}
