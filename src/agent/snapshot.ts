import { formatAmount, type Network } from "../core/assets.js";
import type { PriceFeed } from "../demo/prices.js";
import type { MirrorNode } from "../hedera/mirror.js";
import { quoteExactInput } from "../hedera/saucerswap.js";
import { balanceOf } from "../hedera/wallet.js";
import type { Buyer, SellerQuote } from "../market/buyer.js";
import type { SellerDirectory } from "../market/directory.js";
import type { TrackRecord } from "../market/track.js";
import type { MarketSnapshot, VenueCurve } from "./scenarios.js";
import { bazaarListing, discoverBazaar } from "../market/bazaar.js";

export interface SnapshotDeps {
  network: Network;
  /** Where to read the x402 Bazaar from; omit to skip outside sellers. */
  facilitatorUrl?: string;
  /** Resource URLs that are our own sellers, kept out of the Bazaar listing. */
  ownResources?: string[];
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
  "HBAR>USDC": ["10", "30", "100", "1000"],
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
  const bazaar = d.facilitatorUrl ? await discoverBazaar({ facilitatorUrl: d.facilitatorUrl, network: d.network, exclude: d.ownResources }).catch(() => []) : [];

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
    bazaar,
  };
}

/** A worked example of the style, for a different goal, so smaller models see the idioms. */
export const EXAMPLE_PLAN = `const sellers = await api.agents.list({});
const forecaster = sellers.find((s) => s.name.startsWith("forecast."));
let expectRise = false;
if (forecaster) {
  const record = await api.agents.track({ seller: forecaster.name });
  const f = await api.agents.ask({ seller: forecaster.name, question: "HBAR over the next 10 minutes?", input: { horizonMinutes: 10 } });
  const trust = record.score === null ? 0.5 : record.score; // weight a seller by its track record
  expectRise = f.direction === "up" && f.confidence * trust > 0.3;
}
const half = 10n * 10n ** 8n; // 10 HBAR in tinybars
const done = [];
for (let i = 0; i < 2; i++) {
  if (i === 0 && expectRise) await api.time.sleep({ seconds: 300 });
  const q = await api.dex.quote({ sell: "HBAR", buy: "USDC", sellAmount: half });
  const minBuyAmount = (q.buyAmount * 98n) / 100n; // accept at most 2% slippage
  try {
    const r = await api.dex.swap({ sell: "HBAR", buy: "USDC", sellAmount: half, minBuyAmount });
    done.push({ sold: half, bought: r.bought });
  } catch (e) {
    console.log("skipped a swap: " + e.message);
  }
  if (i === 0) await api.time.sleep({ seconds: 300 });
}
return { swaps: done.length, done };
`;

const EXAMPLE = `Example of a well-formed plan, for a different goal ("Sell 20 HBAR for USDC in two halves five minutes apart; wait first if a trusted forecast expects a rise"):
\`\`\`js
${EXAMPLE_PLAN}\`\`\``;

/** What the planner is told about the world before it writes the plan. */
export function describeWorld(snap: MarketSnapshot, d: { network: Network; account?: string; directory: SellerDirectory; track?: TrackRecord; paths: { name: string; summary: string }[] }): string {
  const bal = Object.entries(snap.balances)
    .map(([a, v]) => formatAmount(a, v))
    .join(", ");
  const venue = snap.venue
    .map((c) => `${c.points.map((p) => `${formatAmount(c.sell, p.sellAmount)} -> ${formatAmount(c.buy, p.buyAmount)}`).join(", ")} (fee tier ${c.fee / 10_000}%)`)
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
    venue
      ? `SaucerSwap right now: ${venue}. Bigger trades get worse prices, so keep each swap small next to the pool. Quotes move with the market; always quote right before swapping.`
      : "SaucerSwap returned no quotes right now.",
    sellers,
    quoted.length ? `Sellers that quoted just now: ${quoted.join(", ")}.` : "No directory seller quoted just now; do not plan on api.agents.ask.",
    records.length ? `Track records so far: ${records.join("; ")}.` : "",
    snap.bazaar?.length
      ? `Other agents' paid services in the x402 Bazaar, callable with api.bazaar.call({ resource, params }) (each paid only if it answers):\n${bazaarListing(
          [...snap.bazaar].sort((a, b) => (a.amount < b.amount ? -1 : 1)).slice(0, 8),
        )
          .map((b) => `- ${b.name}: ${b.description.replace(new RegExp(`^${b.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}:\\s*`), "").slice(0, 140)} Price: ${b.price}. ${b.method} ${b.resource}${b.params.length ? `; params: ${b.params.join("; ")}` : ""}${"body" in b && b.body !== undefined ? `; body like ${JSON.stringify(b.body).slice(0, 200)}` : ""}${b.example !== undefined ? `; example answer: ${JSON.stringify(b.example).slice(0, 160)}` : ""}`)
          .join("\n")}`
      : "",
    `Before the owner signs, the plan is dry-run in these simulated worlds, with simulated time: ${d.paths.map((p) => `${p.name} (${p.summary})`).join("; ")}. Seller answers there are simulated too, and in one world every seller is wrong.`,
    EXAMPLE,
  ]
    .filter(Boolean)
    .join("\n");
}

/** The snapshot as it goes on the audit trail: enough to rebuild the dry-run worlds exactly. */
export interface SnapshotRecord {
  at: number;
  price: number;
  priceSource: string;
  /** [t, o, h, l, c, v] per minute. */
  history: [number, number, number, number, number, number][];
  balances: Record<string, bigint>;
  venue: MarketSnapshot["venue"];
  quotes: Record<string, { asset: string; amount: bigint; payTo: string }>;
  examples: Record<string, unknown>;
  demoSellers?: MarketSnapshot["demoSellers"];
  bazaar?: MarketSnapshot["bazaar"];
}

export function recordSnapshot(s: MarketSnapshot): SnapshotRecord {
  return {
    at: s.at,
    price: s.price,
    priceSource: s.priceSource,
    history: s.history.map((c) => [c.t, c.o, c.h, c.l, c.c, c.v]),
    balances: s.balances,
    venue: s.venue,
    quotes: Object.fromEntries([...s.sellerQuotes].map(([k, q]) => [k, { asset: q.asset, amount: q.amount, payTo: q.payTo }])),
    examples: Object.fromEntries(s.sellerExamples),
    demoSellers: s.demoSellers,
    bazaar: s.bazaar,
  };
}

export function restoreSnapshot(r: SnapshotRecord, network: Network): MarketSnapshot {
  return {
    at: r.at,
    price: r.price,
    priceSource: r.priceSource,
    history: r.history.map(([t, o, h, l, c, v]) => ({ t, o, h, l, c, v })),
    balances: r.balances,
    venue: r.venue,
    sellerQuotes: new Map(
      Object.entries(r.quotes).map(([k, q]) => [k, { url: "", network, asset: q.asset, amount: q.amount, payTo: q.payTo, requirements: {} as never, paymentRequired: {} as never }]),
    ),
    sellerExamples: new Map(Object.entries(r.examples ?? {})),
    demoSellers: r.demoSellers,
    bazaar: r.bazaar,
  };
}
