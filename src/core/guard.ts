import { totals } from "./card.js";
import type { Card, Effect, PlanApi } from "./types.js";

export class OutsideSignedCard extends Error {}

/**
 * Live-run wrapper: every write is checked against the signed card before it is
 * sent. This mirrors, off-chain, what the on-chain limits enforce.
 */
export function guarded(card: Card, live: PlanApi, quoteFor: (seller: string) => Promise<{ payTo: string; asset: string; amount: bigint }>): { api: PlanApi; effects: Effect[] } {
  const effects: Effect[] = [];
  const admit = (e: Effect) => {
    const t = totals([...effects, e]);
    for (const [a, v] of Object.entries(t.maxOut)) {
      if (v > (card.maxOut[a] ?? 0n)) throw new OutsideSignedCard(`more ${a} would leave than was signed`);
    }
    for (const [payee, m] of Object.entries(t.payees)) {
      const allowed = card.payees[payee];
      if (!allowed) throw new OutsideSignedCard(`${payee} is not a signed payee`);
      for (const [a, v] of Object.entries(m)) {
        if (v > (allowed[a] ?? 0n)) throw new OutsideSignedCard(`${payee} would be paid more ${a} than was signed`);
      }
    }
    effects.push(e);
  };
  const api: PlanApi = {
    price: (b, q) => live.price(b, q),
    async ask(seller, question) {
      const q = await quoteFor(seller);
      admit({ kind: "pay", to: q.payTo, asset: q.asset, amount: q.amount, reason: `ask ${seller}` });
      return live.ask(seller, question);
    },
    async swap(a) {
      admit({ kind: "swap", ...a });
      return live.swap(a);
    },
    async pay(a) {
      admit({ kind: "pay", ...a });
      return live.pay(a);
    },
  };
  return { api, effects };
}

/** After the run: did at least the signed minimum arrive? */
export function arrived(card: Card, effects: Effect[]): boolean {
  const t = totals(effects);
  return Object.entries(card.minIn).every(([a, v]) => (t.minIn[a] ?? 0n) >= v);
}
