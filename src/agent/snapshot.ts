import { formatAmount, type Network } from "../core/assets.js";
import type { PriceFeed } from "../demo/prices.js";
import type { MirrorNode } from "../hedera/mirror.js";
import { quoteExactInput } from "../hedera/saucerswap.js";
import { balanceOf } from "../hedera/wallet.js";
import type { Buyer, SellerQuote } from "../market/buyer.js";
import type { SellerDirectory } from "../market/directory.js";
import type { TrackRecord } from "../market/track.js";
import type { MarketSnapshot, VenueCurve } from "./scenarios.js";

export interface SnapshotDeps {
  network: Network;
  mirror: MirrorNode;
  feed: PriceFeed;
  account?: string;
  /** The agent's EVM address, so pool quotes can be simulated as its own swaps. */
  evm?: `0x${string}`;
  directory: SellerDirectory;
  buyer?: Buyer;
  demoSellers?: MarketSnapshot["demoSellers"];
}

const SIZES: Record<string, string[]> = {
  "HBAR>USDC": ["10", "100", "1000"],
  "USDC>HBAR": ["1", "10", "100"],
};

async function curve(d: SnapshotDeps, sell: string, buy: string, sizes: string[]): Promise<VenueCurve | null> {
  const { toUnits } = await import("../core/assets.js");
  const points: VenueCurve["points"] = [];
  let fee = 3000;
  for (const s of sizes) {
    try {
      const q = await quoteExactInput(d.mirror, d.network, { sell, buy, sellAmount: toUnits(sell, s), from: d.evm });
      points.push({ sellAmount: q.sellAmount, buyAmount: q.buyAmount });
      fee = q.fee;
    } catch {
      /* no pool or no depth at this size */
    }
  }
  return points.length ? { sell, buy, fee, points } : null;
}

/** Everything live a dry run starts from: price history, balances, pool depth and seller quotes. */
export async function takeSnapshot(d: SnapshotDeps): Promise<MarketSnapshot> {
  const at = Date.now();
  const [history, , balances, curves] = await Promise.all([
    d.feed.candles(120),
    d.directory.refresh(),
    (async () => {
      if (!d.account) return {} as Record<string, bigint>;
      const [hbar, usdc] = await Promise.all([
        balanceOf(d.mirror, d.network, d.account, "HBAR"),
        balanceOf(d.mirror, d.network, d.account, "USDC").catch(() => 0n),
      ]);
      return { HBAR: hbar, USDC: usdc } as Record<string, bigint>;
    })(),
    Promise.all(Object.entries(SIZES).map(([k, sizes]) => curve(d, k.split(">")[0]!, k.split(">")[1]!, sizes))),
  ]);
  const last = history[history.length - 1];
  if (!last) throw new Error(`no HBAR price history from ${d.feed.source}`);

  const sellerQuotes = new Map<string, SellerQuote>();
  const sellerExamples = new Map<string, unknown>();
  await Promise.all(
    d.directory
      .list()
      .filter((e) => e.online)
      .map(async (e) => {
        if (e.manifest?.example !== undefined) sellerExamples.set(e.name, e.manifest.example);
        if (!d.buyer) return;
        try {
          sellerQuotes.set(e.name, await d.buyer.quote(d.directory.askUrl(e.name)));
        } catch {
          /* seller would not quote: plans cannot use it this time */
        }
      }),
  );
  return {
    at,
    price: last.c,
    priceSource: d.feed.source,
    history,
    balances,
    venue: curves.filter((c): c is VenueCurve => c !== null),
    sellerQuotes,
    sellerExamples,
    demoSellers: d.demoSellers,
  };
}

/** What the planner is told about the world before it writes the plan. */
export function describeWorld(snap: MarketSnapshot, d: { network: Network; account?: string; directory: SellerDirectory; track?: TrackRecord; paths: { name: string; summary: string }[] }): string {
  const bal = Object.entries(snap.balances)
    .map(([a, v]) => formatAmount(a, v))
    .join(", ");
  const venue = snap.venue
    .map((c) => {
      const p = c.points[c.points.length - 1]!;
      return `${formatAmount(c.sell, p.sellAmount)} -> ${formatAmount(c.buy, p.buyAmount)} (fee tier ${c.fee / 10_000}%)`;
    })
    .join("; ");
  const quoted = [...snap.sellerQuotes.keys()];
  const sellers = d.directory.describe();
  const records = d.track
    ? quoted
        .map((s) => d.track!.summary(s))
        .filter((t) => t.answers > 0)
        .map((t) => `${t.seller}: ${t.scored} of ${t.answers} answers scored, mean ${t.score ?? "n/a"}`)
    : [];
  return [
    `Network: ${d.network}. The agent account is ${d.account ?? "not configured"}.`,
    `Balances: ${bal || "unknown"}.`,
    `HBAR is $${snap.price.toFixed(5)} (${snap.priceSource}, one-minute candles).`,
    venue ? `SaucerSwap right now: ${venue}. Quotes move with the market; always quote before swapping.` : "SaucerSwap returned no quotes right now.",
    sellers,
    quoted.length ? `Sellers that quoted just now: ${quoted.join(", ")}.` : "No seller quoted just now; do not plan on buying answers.",
    records.length ? `Track records so far: ${records.join("; ")}.` : "",
    `Before the owner signs, the plan is dry-run in these simulated worlds, with simulated time: ${d.paths.map((p) => `${p.name} (${p.summary})`).join("; ")}. Seller answers there are simulated too, and in one world every seller is wrong.`,
  ]
    .filter(Boolean)
    .join("\n");
}
