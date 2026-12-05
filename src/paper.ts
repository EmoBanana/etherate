import type { ChatModel } from "./agent/models.js";
import { buildScenarios, MARKET_PATHS, type MarketSnapshot } from "./agent/scenarios.js";
import { EXAMPLE_PLAN } from "./agent/snapshot.js";
import { toUnits, type Network } from "./core/assets.js";
import type { Clock, DryContext, Effect, Tool } from "./core/types.js";
import type { Candle, PriceFeed } from "./demo/prices.js";
import type { Trade } from "./hedera/tools.js";
import type { ToolHooks } from "./jobs/service.js";
import type { Seat } from "./jury/jury.js";
import type { SellerDirectory } from "./market/directory.js";
import { manifestOf, type SellerSpec } from "./market/seller.js";
import type { SellerQuote } from "./market/buyer.js";

/**
 * Paper mode: the signed program runs for real, against the world it was
 * planned in (the "steady" path from its own live snapshot), but no money
 * moves. Every write still goes through the guard. Time runs `speed` times
 * faster, so a ten-minute plan finishes in seconds.
 */
export function paperTools(tools: Tool[], hooks: ToolHooks, opts: { speed?: number; fallback: () => MarketSnapshot }): Tool[] {
  const speed = opts.speed ?? 30;
  const snap = hooks.snapshot ?? opts.fallback();
  const world = buildScenarios({ ...snap, at: Date.now() }, MARKET_PATHS.slice(0, 1))[0]!;
  const realStart = Date.now();
  const clock: Clock = {
    start: realStart,
    now: () => realStart + (Date.now() - realStart) * speed,
    sleep: () => undefined,
  };
  const effects: Effect[] = [];
  let n = 0;
  return tools.map((tool) => ({
    ...tool,
    live: async (args: unknown, ctx) => {
      const recorded: Effect[] = [];
      const dry: DryContext = {
        scenario: world,
        clock,
        effects,
        record: (e) => {
          ctx.admit(e);
          recorded.push(e);
          effects.push(e);
        },
      };
      if (tool.name === "time.sleep") {
        const seconds = Number((args as { seconds?: unknown })?.seconds ?? 0);
        await new Promise((r) => setTimeout(r, Math.max(0, (seconds * 1000) / speed)));
        return clock.now();
      }
      const result = await tool.dry(args as never, dry);
      if (tool.kind === "write") {
        n++;
        ctx.note({ label: recorded[0]?.label ?? tool.name, detail: "paper: nothing moved" });
        const a = (args ?? {}) as Record<string, unknown>;
        if (tool.name === "dex.swap") {
          const r = result as { bought: bigint };
          hooks.onTrade?.({ at: new Date().toISOString(), sell: String(a.sell), buy: String(a.buy), sold: a.sellAmount as bigint, bought: r.bought, txId: `paper-${n}` } satisfies Trade);
        }
        if (tool.name === "agents.ask") {
          const e = recorded[0]!.out[0]!;
          hooks.onPurchase?.({
            seller: String(a.seller),
            question: String(a.question ?? ""),
            input: a.input,
            quote: { url: "", network: "hedera:testnet", asset: e.asset, amount: e.amount, payTo: e.to, requirements: {} as never, paymentRequired: {} as never },
            answer: result,
            settlement: null,
          });
        }
      }
      return result;
    },
  }));
}

/** A planner that always proposes the worked example: enough to drive the whole flow without a model. */
export const cannedPlanner: ChatModel = async () => "```js\n" + EXAMPLE_PLAN + "```";

/** Jurors that always pass, with a reason, for running the flow without model keys. */
export function cannedSeats(): Seat[] {
  const vote = (reason: string): ChatModel => async () => JSON.stringify({ verdict: "pass", confidence: 0.9, reason });
  return [
    { id: "juror-1", family: "paper", model: "paper-juror-1", chat: vote("It only swaps HBAR for USDC and buys one forecast, as the goal allows.") },
    { id: "juror-2", family: "paper", model: "paper-juror-2", chat: vote("Every payment goes to SaucerSwap or a listed seller.") },
    { id: "juror-3", family: "paper", model: "paper-juror-3", chat: vote("Amounts stay within the goal, and each swap has a minimum.") },
  ];
}

/** Mark the demo sellers online from their own specs, with no network. */
export function paperDirectory(directory: SellerDirectory, specs: SellerSpec[]): SellerDirectory {
  const byName = new Map(specs.map((s) => [s.name, s]));
  for (const e of directory.list()) {
    const spec = byName.get(e.name);
    if (spec) Object.assign(e, { online: true, manifest: manifestOf(spec), error: undefined });
  }
  directory.refresh = async () => undefined;
  return directory;
}

/** A plausible snapshot with no network: flat-ish history at `price`, a modest pool, the demo sellers' quotes. */
export function paperSnapshot(args: { network: Network; price: number; history?: Candle[]; specs: SellerSpec[]; demoSellers: MarketSnapshot["demoSellers"] }): MarketSnapshot {
  const at = Date.now();
  const end = Math.floor(at / 60_000) * 60;
  const history =
    args.history && args.history.length > 30
      ? args.history
      : Array.from({ length: 120 }, (_, i) => {
          const c = args.price * (1 + 0.002 * Math.sin(i / 6));
          return { t: end - (119 - i) * 60, o: c, h: c * 1.0005, l: c * 0.9995, c, v: 1000 };
        });
  const price = history[history.length - 1]!.c;
  const usdcPerHbar = (h: number, impact: number) => BigInt(Math.floor(h * price * (1 - 0.0015) * (1 - impact) * 1e6));
  const sellerQuotes = new Map<string, SellerQuote>(
    args.specs.map((s) => {
      const m = manifestOf(s);
      return [s.name, { url: "", network: args.network, asset: m.price.asset, amount: BigInt(m.price.amount), payTo: m.price.payTo, requirements: {} as never, paymentRequired: {} as never }];
    }),
  );
  return {
    at,
    price,
    priceSource: "paper",
    history,
    balances: { HBAR: toUnits("HBAR", "1000"), USDC: toUnits("USDC", "10") },
    venue: [
      {
        sell: "HBAR",
        buy: "USDC",
        fee: 1500,
        points: [
          { sellAmount: toUnits("HBAR", "10"), buyAmount: usdcPerHbar(10, 0.002) },
          { sellAmount: toUnits("HBAR", "100"), buyAmount: usdcPerHbar(100, 0.01) },
          { sellAmount: toUnits("HBAR", "1000"), buyAmount: usdcPerHbar(1000, 0.08) },
        ],
      },
    ],
    sellerQuotes,
    sellerExamples: new Map(),
    demoSellers: args.demoSellers,
  };
}

/** Live candles when the exchange answers, none otherwise. */
export async function tryHistory(feed: PriceFeed): Promise<Candle[] | undefined> {
  try {
    return await feed.candles(120);
  } catch {
    return undefined;
  }
}
