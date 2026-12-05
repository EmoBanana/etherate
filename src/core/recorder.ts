import type { Effect, PlanApi, Quote } from "./types.js";

/** What the world looks like in one dry-run scenario. */
export interface Scenario {
  name: string;
  prices: Record<string, number>; // "HBAR/USDC" -> 0.062
  /** What each seller would answer, and what it quotes. */
  sellers: Record<string, { quote: Quote; answer: unknown }>;
}

/** Dry-run tools: reads come from the scenario, writes are recorded and never sent. */
export function recorder(scenario: Scenario): { api: PlanApi; effects: Effect[] } {
  const effects: Effect[] = [];
  const api: PlanApi = {
    async price(base, quote) {
      const p = scenario.prices[`${base}/${quote}`];
      if (p === undefined) throw new Error(`no price for ${base}/${quote}`);
      return p;
    },
    async ask(seller) {
      const s = scenario.sellers[seller];
      if (!s) throw new Error(`unknown seller ${seller}`);
      effects.push({ kind: "pay", to: s.quote.payTo, asset: s.quote.asset, amount: s.quote.amount, reason: `ask ${seller}` });
      return s.answer;
    },
    async swap(a) {
      effects.push({ kind: "swap", ...a });
    },
    async pay(a) {
      effects.push({ kind: "pay", ...a });
    },
  };
  return { api, effects };
}
