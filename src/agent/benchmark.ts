import { fromUnits } from "../core/assets.js";
import type { Candle } from "../demo/prices.js";
import type { Trade } from "../hedera/tools.js";

/**
 * How the agent's timing compared with plain DCA: the same HBAR sold in the
 * same number of equal tranches, evenly spaced over the same window. Both are
 * valued at the market price, so testnet pool quirks do not count for or
 * against the agent.
 */
export interface Benchmark {
  pair: string;
  trades: number;
  sold: string;
  bought: string;
  from: string;
  to: string;
  /** Average market price at the agent's trades, weighted by size. */
  agentPrice: number;
  /** Average market price at plain DCA's tranche times. */
  dcaPrice: number;
  /** Positive when the agent sold HBAR at better prices than DCA would have. */
  edgeBps: number;
}

function priceAt(candles: Candle[], ms: number): number | undefined {
  const minute = Math.floor(ms / 60_000) * 60;
  let best: Candle | undefined;
  for (const c of candles) if (c.t <= minute && (!best || c.t > best.t)) best = c;
  return best?.c;
}

export function benchmarkTrades(trades: Trade[], candles: Candle[], window: { from: number; to: number }): Benchmark | null {
  const sells = trades.filter((t) => t.sell === "HBAR" && t.buy === "USDC");
  if (sells.length === 0 || candles.length === 0) return null;
  let weighted = 0;
  let total = 0;
  for (const t of sells) {
    const p = priceAt(candles, Date.parse(t.at));
    if (p === undefined) return null;
    const amount = Number(fromUnits("HBAR", t.sold));
    weighted += p * amount;
    total += amount;
  }
  if (total === 0) return null;
  const n = sells.length;
  const span = Math.max(0, window.to - window.from);
  const dcaTimes = Array.from({ length: n }, (_, k) => window.from + (n === 1 ? 0 : (k * span) / (n - 1)));
  const dcaPrices = dcaTimes.map((t) => priceAt(candles, t));
  if (dcaPrices.some((p) => p === undefined)) return null;
  const dcaPrice = (dcaPrices as number[]).reduce((x, y) => x + y, 0) / n;
  const agentPrice = weighted / total;
  const sold = sells.reduce((x, t) => x + t.sold, 0n);
  const bought = sells.reduce((x, t) => x + t.bought, 0n);
  return {
    pair: "HBAR/USDC",
    trades: n,
    sold: `${fromUnits("HBAR", sold)} HBAR`,
    bought: `${fromUnits("USDC", bought)} USDC`,
    from: new Date(window.from).toISOString(),
    to: new Date(window.to).toISOString(),
    agentPrice: Math.round(agentPrice * 1e6) / 1e6,
    dcaPrice: Math.round(dcaPrice * 1e6) / 1e6,
    edgeBps: Math.round(((agentPrice - dcaPrice) / dcaPrice) * 10_000 * 10) / 10,
  };
}
