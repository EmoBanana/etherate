import type { Candle } from "./prices.js";

const round = (x: number, dp: number) => Math.round(x * 10 ** dp) / 10 ** dp;

function logReturns(closes: number[]): number[] {
  const out: number[] = [];
  for (let i = 1; i < closes.length; i++) out.push(Math.log(closes[i]! / closes[i - 1]!));
  return out;
}

function stdev(xs: number[]): number {
  if (xs.length < 2) return 0;
  const m = xs.reduce((a, b) => a + b, 0) / xs.length;
  return Math.sqrt(xs.reduce((a, b) => a + (b - m) ** 2, 0) / (xs.length - 1));
}

/** Least-squares slope of y against 0..n-1, and how well the line fits (R squared). */
function trend(ys: number[]): { slope: number; r2: number } {
  const n = ys.length;
  const mx = (n - 1) / 2;
  const my = ys.reduce((a, b) => a + b, 0) / n;
  let sxy = 0;
  let sxx = 0;
  let syy = 0;
  ys.forEach((y, x) => {
    sxy += (x - mx) * (y - my);
    sxx += (x - mx) ** 2;
    syy += (y - my) ** 2;
  });
  const slope = sxx === 0 ? 0 : sxy / sxx;
  const r2 = sxx === 0 || syy === 0 ? 0 : (sxy * sxy) / (sxx * syy);
  return { slope, r2 };
}

export interface Forecast {
  asset: "HBAR";
  quote: "USD";
  price: number;
  horizonMinutes: number;
  direction: "up" | "down" | "flat";
  expectedChangePct: number;
  low: number;
  high: number;
  confidence: number;
  method: string;
  asOf: string;
}

/**
 * Projects the last 30 minutes' log-price trend over the horizon, and calls it
 * flat when the projected move is small next to normal noise.
 */
export function forecast(candles: Candle[], horizonMinutes = 15): Forecast {
  if (candles.length < 31) throw new Error("need at least 31 one-minute candles");
  const closes = candles.slice(-61).map((c) => c.c);
  const price = closes[closes.length - 1]!;
  const { slope, r2 } = trend(closes.slice(-30).map(Math.log));
  const sigma = stdev(logReturns(closes));
  const drift = slope * horizonMinutes;
  const band = sigma * Math.sqrt(horizonMinutes);
  const direction = Math.abs(drift) < 0.25 * band ? "flat" : drift > 0 ? "up" : "down";
  return {
    asset: "HBAR",
    quote: "USD",
    price: round(price, 6),
    horizonMinutes,
    direction,
    expectedChangePct: round((Math.exp(drift) - 1) * 100, 3),
    low: round(price * Math.exp(drift - band), 6),
    high: round(price * Math.exp(drift + band), 6),
    confidence: round(Math.max(0, Math.min(1, r2 * Math.min(1, band === 0 ? 0 : Math.abs(drift) / band))), 2),
    method: "30-minute log-price trend, judged against 60-minute volatility",
    asOf: new Date(candles[candles.length - 1]!.t * 1000).toISOString(),
  };
}

export interface Volatility {
  asset: "HBAR";
  windowMinutes: number;
  horizonMinutes: number;
  /** Typical move over the horizon, one standard deviation, in percent. */
  horizonPct: number;
  annualizedPct: number;
  regime: "low" | "normal" | "high";
  /** How many pieces to split a large trade into in this regime. */
  suggestedTranches: number;
  asOf: string;
}

export function volatility(candles: Candle[], horizonMinutes = 15): Volatility {
  if (candles.length < 11) throw new Error("need at least 11 one-minute candles");
  const closes = candles.slice(-61).map((c) => c.c);
  const sigma = stdev(logReturns(closes));
  const annualizedPct = sigma * Math.sqrt(365 * 24 * 60) * 100;
  const regime = annualizedPct < 40 ? "low" : annualizedPct < 90 ? "normal" : "high";
  return {
    asset: "HBAR",
    windowMinutes: closes.length - 1,
    horizonMinutes,
    horizonPct: round(sigma * Math.sqrt(horizonMinutes) * 100, 3),
    annualizedPct: round(annualizedPct, 1),
    regime,
    suggestedTranches: regime === "low" ? 1 : regime === "normal" ? 2 : 4,
    asOf: new Date(candles[candles.length - 1]!.t * 1000).toISOString(),
  };
}

export interface Liquidity {
  venue: "saucerswap";
  sell: string;
  buy: string;
  /** Output for each trade size, both in smallest units, and the price impact against the smallest size. */
  points: { sellAmount: string; buyAmount: string; impactBps: number }[];
  /** Largest tested size whose impact stays at or under 50 bps, in smallest units of `sell`; "0" if none. */
  maxTrancheUnder50bps: string;
  asOf: string;
}

export async function liquidity(
  quote: (sellAmount: bigint) => Promise<bigint>,
  args: { sell: string; buy: string; sizes: bigint[] },
): Promise<Liquidity> {
  const sizes = [...new Set(args.sizes)].filter((s) => s > 0n).sort((a, b) => (a < b ? -1 : 1));
  if (sizes.length === 0) throw new Error("no trade sizes to test");
  const outs = await Promise.all(sizes.map((s) => quote(s)));
  const ref = Number(outs[0]!) / Number(sizes[0]!);
  const points = sizes.map((s, i) => {
    const rate = Number(outs[i]!) / Number(s);
    return { sellAmount: s.toString(), buyAmount: outs[i]!.toString(), impactBps: ref > 0 ? round((1 - rate / ref) * 10_000, 1) : 0 };
  });
  const ok = points.filter((p) => p.impactBps <= 50);
  return {
    venue: "saucerswap",
    sell: args.sell,
    buy: args.buy,
    points,
    maxTrancheUnder50bps: ok.length ? ok[ok.length - 1]!.sellAmount : "0",
    asOf: new Date().toISOString(),
  };
}
