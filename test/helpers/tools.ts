import { fromScenario, Toolset } from "../../src/core/toolset.js";
import type { Scenario, Tool } from "../../src/core/types.js";

export interface SellerFixture {
  quote: { payTo: string; asset: string; amount: bigint };
  answer: unknown;
}

/** Live behaviour for the test tools; anything missing throws. */
export interface Fakes {
  price?: () => Promise<number>;
  quote?: (seller: string) => Promise<{ payTo: string; asset: string; amount: bigint }>;
  answer?: (seller: string) => Promise<unknown>;
  swapped?: (args: unknown) => void;
  paid?: (args: unknown) => void;
}

/** A small toolset shaped like the DeFi demo, driven by scenario data and fakes. */
export function testToolset(fakes: Fakes = {}): Toolset {
  const need = <T>(v: T | undefined, name: string): T => {
    if (!v) throw new Error(`no fake for ${name}`);
    return v;
  };
  const price: Tool<{ base: string; quote: string }, number> = {
    name: "market.price",
    kind: "read",
    description: "Current price of base in quote.",
    input: "{ base: Asset; quote: Asset }",
    output: "number",
    dry: (a, ctx) => fromScenario<number>(ctx.scenario, "market.price", a),
    live: async () => need(fakes.price, "price")(),
  };
  const ask: Tool<{ seller: string; question: string }, unknown> = {
    name: "agents.ask",
    kind: "write",
    description: "Ask a paid seller agent a question.",
    input: "{ seller: string; question: string }",
    output: "any",
    dry: (a, ctx) => {
      const s = fromScenario<SellerFixture>(ctx.scenario, "agents.ask", a);
      ctx.record({ tool: "agents.ask", out: [{ ...s.quote, to: s.quote.payTo }], in: [], label: `ask ${a.seller}` });
      return s.answer;
    },
    live: async (a, ctx) => {
      const q = await need(fakes.quote, "quote")(a.seller);
      ctx.admit({ tool: "agents.ask", out: [{ ...q, to: q.payTo }], in: [], label: `ask ${a.seller}` });
      return need(fakes.answer, "answer")(a.seller);
    },
  };
  const swap: Tool<{ sell: string; sellAmount: bigint; buy: string; minBuyAmount: bigint }, { txId: string }> = {
    name: "dex.swap",
    kind: "write",
    description: "Swap on SaucerSwap, refusing to settle below minBuyAmount.",
    input: "{ sell: Asset; sellAmount: bigint; buy: Asset; minBuyAmount: bigint }",
    output: "{ txId: string }",
    dry: (a, ctx) => {
      ctx.record({ tool: "dex.swap", out: [{ asset: a.sell, amount: a.sellAmount, to: "saucerswap" }], in: [{ asset: a.buy, amount: a.minBuyAmount }], label: "swap" });
      return { txId: "dry-run" };
    },
    live: async (a, ctx) => {
      ctx.admit({ tool: "dex.swap", out: [{ asset: a.sell, amount: a.sellAmount, to: "saucerswap" }], in: [{ asset: a.buy, amount: a.minBuyAmount }], label: "swap" });
      fakes.swapped?.(a);
      ctx.note({ label: "swap", txId: "0.0.11730923@1796479000.000000001" });
      return { txId: "0.0.11730923@1796479000.000000001" };
    },
  };
  const pay: Tool<{ to: string; asset: string; amount: bigint }, { txId: string }> = {
    name: "wallet.pay",
    kind: "write",
    description: "Pay a recipient.",
    input: "{ to: string; asset: Asset; amount: bigint }",
    output: "{ txId: string }",
    dry: (a, ctx) => {
      ctx.record({ tool: "wallet.pay", out: [{ asset: a.asset, amount: a.amount, to: a.to }], in: [], label: `pay ${a.to}` });
      return { txId: "dry-run" };
    },
    live: async (a, ctx) => {
      ctx.admit({ tool: "wallet.pay", out: [{ asset: a.asset, amount: a.amount, to: a.to }], in: [], label: `pay ${a.to}` });
      fakes.paid?.(a);
      return { txId: "0.0.1@2.2" };
    },
  };
  return new Toolset().add(price, ask, swap, pay);
}

export const seller = (payTo: string, amount: bigint, answer: unknown): SellerFixture => ({
  quote: { payTo, asset: "USDC", amount },
  answer,
});

export const scenario = (name: string, price: number, answer: unknown): Scenario => ({
  name,
  data: { "market.price": price, "agents.ask": seller("0.0.1001", 20_000n, answer) },
});
