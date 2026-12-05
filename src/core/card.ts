import type { Asset, Card, Effect } from "./types.js";

type Totals = Pick<Card, "maxOut" | "minIn" | "payees">;

const add = (m: Record<string, bigint>, k: string, v: bigint) => {
  m[k] = (m[k] ?? 0n) + v;
};

/** Net outcome of one run's effects. */
export function totals(effects: Effect[]): Totals {
  const t: Totals = { maxOut: {}, minIn: {}, payees: {} };
  for (const e of effects) {
    if (e.kind === "swap") {
      add(t.maxOut, e.sell, e.sellAmount);
      add(t.minIn, e.buy, e.minBuyAmount);
    } else {
      add(t.maxOut, e.asset, e.amount);
      add((t.payees[e.to] ??= {}), e.asset, e.amount);
    }
  }
  return t;
}

const maxInto = (into: Record<Asset, bigint>, from: Record<Asset, bigint>) => {
  for (const [k, v] of Object.entries(from)) if (v > (into[k] ?? 0n)) into[k] = v;
};

/**
 * Worst case across scenarios: the most that could leave, the most each payee
 * could get, and the least that is guaranteed to arrive.
 */
export function worstCase(goal: string, planHash: string, runs: Effect[][]): Card {
  if (runs.length === 0) throw new Error("need at least one dry run");
  const all = runs.map(totals);
  const card: Card = { goal, planHash, maxOut: {}, minIn: {}, payees: {} };
  for (const t of all) {
    maxInto(card.maxOut, t.maxOut);
    for (const [payee, m] of Object.entries(t.payees)) maxInto((card.payees[payee] ??= {}), m);
  }
  const inAssets = new Set(all.flatMap((t) => Object.keys(t.minIn)));
  for (const a of inAssets) {
    card.minIn[a] = all.map((t) => t.minIn[a] ?? 0n).reduce((x, y) => (y < x ? y : x));
  }
  return card;
}

/** The few lines the owner actually reads. */
export function renderCard(card: Card, fmt: (asset: Asset, amount: bigint) => string): string {
  const list = (m: Record<Asset, bigint>) =>
    Object.entries(m).sort(([a], [b]) => a.localeCompare(b)).map(([a, v]) => fmt(a, v)).join(", ") || "nothing";
  const payees = Object.keys(card.payees);
  return [
    `Goal: ${card.goal}`,
    `At most leaves: ${list(card.maxOut)}`,
    `At least arrives: ${list(card.minIn)}`,
    `Paid only to: ${payees.length ? payees.join(", ") : "nobody"}`,
  ].join("\n");
}
