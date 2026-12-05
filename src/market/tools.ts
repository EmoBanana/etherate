import type { SettleResponse } from "@x402/core/types";
import { formatAmount } from "../core/assets.js";
import { fromScenario } from "../core/toolset.js";
import type { Moment, Tool } from "../core/types.js";
import { hashscan } from "../hedera/ids.js";
import type { Buyer, SellerQuote } from "./buyer.js";
import type { SellerDirectory } from "./directory.js";
import type { TrackRecord, TrackSummary } from "./track.js";

/** What a dry run needs to know about a seller: its real quote and a hypothetical answer. */
export interface AskFixture {
  quote: { payTo: string; asset: string; amount: bigint };
  answer: unknown;
}

export interface Purchase {
  seller: string;
  question: string;
  input?: unknown;
  quote: SellerQuote;
  answer: unknown;
  settlement: SettleResponse | null;
}

type AskArgs = { seller: string; question: string; input?: unknown };

const feeLabel = (seller: string, asset: string, amount: bigint) => {
  try {
    return `ask ${seller} (${formatAmount(asset, amount)})`;
  } catch {
    return `ask ${seller}`;
  }
};

/** The general market tools: any x402 seller in the directory becomes callable from a plan. */
export function marketTools(opts: { directory: SellerDirectory; buyer?: Buyer; onPurchase?: (p: Purchase) => void; track?: TrackRecord }): Tool[] {
  const ask: Tool<AskArgs, unknown> = {
    name: "agents.ask",
    kind: "write",
    description: "Ask a seller agent from the directory. You pay its fee, and only if it answers.",
    input: "{ seller: string; question: string; input?: object }",
    output: "any",
    dry: (a, ctx) => {
      const s = fromScenario<AskFixture>(ctx.scenario, "agents.ask", a, ctx.clock);
      ctx.record({ tool: "agents.ask", out: [{ asset: s.quote.asset, amount: s.quote.amount, to: s.quote.payTo }], in: [], label: feeLabel(a.seller, s.quote.asset, s.quote.amount) });
      return s.answer;
    },
    live: async (a, ctx) => {
      if (!opts.buyer) throw new Error("no x402 buyer is configured for live runs");
      const quote = await opts.buyer.quote(opts.directory.askUrl(a.seller));
      ctx.admit({ tool: "agents.ask", out: [{ asset: quote.asset, amount: quote.amount, to: quote.payTo }], in: [], label: feeLabel(a.seller, quote.asset, quote.amount) });
      const { answer, settlement } = await opts.buyer.ask(quote, { question: a.question, input: a.input });
      const txId = settlement?.transaction || undefined;
      ctx.note({ label: feeLabel(a.seller, quote.asset, quote.amount), txId, link: txId ? hashscan(quote.network, "transaction", txId) : undefined });
      opts.onPurchase?.({ seller: a.seller, question: a.question, input: a.input, quote, answer, settlement });
      return answer;
    },
  };

  const list: Tool<Record<string, never>, { name: string; service: string; fee: string; input: string; answer: string }[]> = {
    name: "agents.list",
    kind: "read",
    description: "The seller agents you can ask, with what they sell and their fee.",
    input: "{}",
    output: "{ name: string; service: string; fee: string; input: string; answer: string }[]",
    dry: () => listing(opts.directory),
    live: async () => listing(opts.directory),
  };
  const tools: Tool[] = [ask, list];
  if (opts.track) {
    const track = opts.track;
    const record: Tool<unknown, TrackSummary> = {
      name: "agents.track",
      kind: "read",
      description: "A seller's track record: how its past measurable answers scored against what the market then did, from 0 (wrong) to 1 (right).",
      input: "{ seller: string }",
      output: "{ seller: string; answers: number; scored: number; score: number | null; recent: number[] }",
      dry: (a) => track.summary(sellerOf(a)),
      live: async (a) => track.summary(sellerOf(a)),
    };
    tools.push(record);
  }
  return tools;
}

function sellerOf(a: unknown): string {
  const s = a && typeof a === "object" ? (a as { seller?: unknown }).seller : undefined;
  if (typeof s !== "string" || !s) throw new Error("seller is required");
  return s;
}

function listing(d: SellerDirectory) {
  return d
    .list()
    .filter((e) => e.online && e.manifest)
    .map((e) => {
      const m = e.manifest!;
      return { name: m.name, service: m.service, fee: `${m.price.amount} ${m.price.asset} units`, input: m.input, answer: m.output };
    });
}

/**
 * Scenario data for agents.ask: real quotes fetched before the dry run, and a
 * hypothetical answer per seller for this scenario.
 */
export function askScenario(quotes: Map<string, SellerQuote>, answer: (seller: string, input: unknown, at: Moment) => unknown) {
  return (a: AskArgs, at: Moment): AskFixture => {
    const q = quotes.get(a.seller);
    if (!q) throw new Error(`no quote for seller ${a.seller}; is it in the directory and online?`);
    return { quote: { payTo: q.payTo, asset: q.asset, amount: q.amount }, answer: answer(a.seller, a.input, at) };
  };
}
