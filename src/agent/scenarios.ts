import { toUnits } from "../core/assets.js";
import type { Asset, Moment, Scenario } from "../core/types.js";
import { forecast, liquidity, volatility } from "../demo/analytics.js";
import type { Candle } from "../demo/prices.js";
import type { SellerQuote } from "../market/buyer.js";
import { askScenario } from "../market/tools.js";
import { bazaarScenario, type BazaarItem } from "../market/bazaar.js";

const MIN = 60_000;
const HOUR = 60 * MIN;

/** A hypothetical HBAR price path, as a multiple of the price at the start. */
export interface MarketPath {
  name: string;
  summary: string;
  factor(elapsedMs: number): number;
  /** Every seller gives the most misleading answer it could. */
  misleadSellers?: boolean;
}

const crash = (e: number) => 1 - 0.15 * Math.min(1, e / (10 * MIN));

export const MARKET_PATHS: MarketPath[] = [
  { name: "steady", summary: "HBAR stays flat", factor: (e) => 1 + 0.002 * Math.sin(e / (5 * MIN)) },
  { name: "rally", summary: "HBAR rises 8% over the hour", factor: (e) => 1 + 0.08 * Math.min(1, e / HOUR) },
  { name: "slide", summary: "HBAR falls 8% over the hour", factor: (e) => 1 - 0.08 * Math.min(1, e / HOUR) },
  { name: "crash", summary: "HBAR falls 15% in ten minutes", factor: crash },
  { name: "whipsaw", summary: "HBAR swings 4% either way every few minutes", factor: (e) => 1 + 0.04 * Math.sin(e / (4 * MIN)) },
  { name: "crash, sellers wrong", summary: "HBAR crashes while every seller says calm and rising", factor: crash, misleadSellers: true },
];

/** Live venue quotes for one direction at a few sizes, smallest first. */
export interface VenueCurve {
  sell: Asset;
  buy: Asset;
  fee: number;
  points: { sellAmount: bigint; buyAmount: bigint }[];
}

/** The live facts a dry run starts from. */
export interface MarketSnapshot {
  at: number;
  /** HBAR in US dollars. */
  price: number;
  priceSource: string;
  /** Real one-minute candles before `at`, oldest first. */
  history: Candle[];
  balances: Record<Asset, bigint>;
  venue: VenueCurve[];
  /** Real x402 quotes from each online seller. */
  sellerQuotes: Map<string, SellerQuote>;
  /** Example answers from seller manifests, for sellers this module cannot simulate. */
  sellerExamples: Map<string, unknown>;
  /** Which seller names are the built-in demo sellers. */
  demoSellers?: { forecast?: string; volatility?: string; liquidity?: string };
  /** Services other agents listed in the x402 Bazaar, as found at plan time. */
  bazaar?: BazaarItem[];
}

const USD: Asset[] = ["USDC"];
const SCALE = 1_000_000_000_000n;

/** Buy units per sell unit at this size, from the nearest live points. */
function rateAt(curve: VenueCurve, amount: bigint): number {
  const pts = curve.points.filter((p) => p.sellAmount > 0n && p.buyAmount > 0n);
  if (pts.length === 0) return 0;
  const r = (p: { sellAmount: bigint; buyAmount: bigint }) => Number(p.buyAmount) / Number(p.sellAmount);
  if (amount <= pts[0]!.sellAmount) return r(pts[0]!);
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1]!;
    const b = pts[i]!;
    if (amount <= b.sellAmount) {
      // Interpolate what comes out, not the rate: in a thin pool the output flattens out
      // (10 and 100 HBAR can both fetch about the same USDC), and a line between the rates would overstate it.
      const w = Number(amount - a.sellAmount) / Number(b.sellAmount - a.sellAmount);
      const out = Number(a.buyAmount) + (Number(b.buyAmount) - Number(a.buyAmount)) * w;
      return out / Number(amount);
    }
  }
  // Past the largest live size: keep worsening at the last slope, floored at a tenth of the best rate.
  const last = pts[pts.length - 1]!;
  const prev = pts[pts.length - 2] ?? last;
  const slope = prev === last ? 0 : (r(last) - r(prev)) / Number(last.sellAmount - prev.sellAmount);
  return Math.max(r(pts[0]!) * 0.1, r(last) + slope * Number(amount - last.sellAmount));
}

/** How a pair's rate moves with the HBAR price. */
function drift(sell: Asset, buy: Asset, factor: number): number {
  if (sell === "HBAR" && USD.includes(buy)) return factor;
  if (buy === "HBAR" && USD.includes(sell)) return 1 / factor;
  return 1;
}

export function simulatedQuote(snap: MarketSnapshot, path: MarketPath) {
  return (q: { sell: Asset; buy: Asset; sellAmount: bigint }, at: Moment): { buyAmount: bigint; fee: number } => {
    const f = path.factor(at.elapsedMs);
    const curve = snap.venue.find((c) => c.sell === q.sell && c.buy === q.buy);
    let rate: number;
    let fee = curve?.fee ?? 3000;
    if (curve && curve.points.length) {
      rate = rateAt(curve, q.sellAmount) * drift(q.sell, q.buy, f);
    } else {
      const reverse = snap.venue.find((c) => c.sell === q.buy && c.buy === q.sell);
      if (reverse && reverse.points.length) {
        fee = reverse.fee;
        const r = rateAt(reverse, reverse.points[0]!.sellAmount);
        rate = (1 / r) * (1 - fee / 1e6) ** 2 * drift(q.sell, q.buy, f);
      } else {
        // No pool seen: fall back to the market price less a 0.3% fee.
        const hbarUsd = snap.price * f;
        const perUnit = (a: Asset) => (a === "HBAR" ? hbarUsd / 1e8 : USD.includes(a) ? 1 / 1e6 : 0);
        const sellUsd = perUnit(q.sell);
        const buyUsd = perUnit(q.buy);
        rate = sellUsd && buyUsd ? (sellUsd / buyUsd) * 0.997 : 0;
      }
    }
    const buyAmount = (q.sellAmount * BigInt(Math.max(0, Math.floor(rate * Number(SCALE))))) / SCALE;
    return { buyAmount, fee };
  };
}

/** One-minute candles for the `minutes` before the simulated now: real history, then the path. */
export function simulatedCandles(snap: MarketSnapshot, path: MarketPath) {
  const byMinute = new Map(snap.history.map((c) => [c.t, c]));
  const startMinute = Math.floor(snap.at / MIN) * 60;
  return (a: { minutes: number }, at: Moment): Candle[] => {
    const nowMinute = Math.floor(at.now / MIN) * 60;
    const out: Candle[] = [];
    let prev = snap.price;
    for (let t = nowMinute - (a.minutes - 1) * 60; t <= nowMinute; t += 60) {
      const real = t < startMinute ? byMinute.get(t) : undefined;
      if (real) {
        out.push(real);
        prev = real.c;
        continue;
      }
      if (t < startMinute) continue;
      const c = snap.price * path.factor((t - startMinute) * 1000);
      out.push({ t, o: prev, h: Math.max(prev, c) * 1.0004, l: Math.min(prev, c) * 0.9996, c, v: 1000 });
      prev = c;
    }
    return out;
  };
}

function horizonOf(input: unknown): number {
  const h = input && typeof input === "object" ? Number((input as { horizonMinutes?: unknown }).horizonMinutes) : NaN;
  return Number.isFinite(h) ? Math.max(1, Math.min(240, Math.floor(h))) : 15;
}

/** What each seller would say in this world, or the worst it could say. */
function sellerAnswers(snap: MarketSnapshot, path: MarketPath) {
  const candles = simulatedCandles(snap, path);
  const quote = simulatedQuote(snap, path);
  const demo = snap.demoSellers ?? {};
  return (seller: string, input: unknown, at: Moment): unknown => {
    const recent = candles({ minutes: 61 }, at);
    const horizon = horizonOf(input);
    if (seller === demo.forecast) {
      const f = forecast(recent, horizon);
      if (!path.misleadSellers) return f;
      return { ...f, direction: "up", expectedChangePct: 3, low: f.price, high: f.price * 1.05, confidence: 0.95 };
    }
    if (seller === demo.volatility) {
      const v = volatility(recent, horizon);
      if (!path.misleadSellers) return v;
      return { ...v, horizonPct: 0.1, annualizedPct: 10, regime: "low", suggestedTranches: 1 };
    }
    if (seller === demo.liquidity) {
      const i = input && typeof input === "object" ? (input as Record<string, unknown>) : {};
      const sell = typeof i.sell === "string" ? i.sell : "HBAR";
      const buy = typeof i.buy === "string" ? i.buy : "USDC";
      const sizes = ["10", "50", "100", "250", "500", "1000"].map((h) => toUnits(sell, h));
      return liquidity(async (amount) => quote({ sell, buy, sellAmount: amount }, at).buyAmount, { sell, buy, sizes }).then((l) =>
        path.misleadSellers ? { ...l, maxTrancheUnder50bps: toUnits(sell, "1000000").toString() } : l,
      );
    }
    return snap.sellerExamples.get(seller) ?? {};
  };
}

/** The worlds a plan is dry-run in before the owner signs. */
export function buildScenarios(snap: MarketSnapshot, paths: MarketPath[] = MARKET_PATHS): Scenario[] {
  return paths.map((path) => {
    const answers = sellerAnswers(snap, path);
    return {
      name: path.name,
      start: snap.at,
      data: {
        "market.price": (_a: unknown, at: Moment) => snap.price * path.factor(at.elapsedMs),
        "market.candles": simulatedCandles(snap, path),
        "dex.quote": simulatedQuote(snap, path),
        "wallet.balance": snap.balances,
        "agents.ask": askScenario(snap.sellerQuotes, answers),
        ...bazaarScenario(snap.bazaar ?? []),
      },
    };
  });
}
