import type { Network } from "../core/assets.js";
import { toUnits } from "../core/assets.js";
import type { MirrorNode } from "../hedera/mirror.js";
import { quoteExactInput } from "../hedera/saucerswap.js";
import type { SellerSpec } from "../market/seller.js";
import { forecast, liquidity, volatility } from "./analytics.js";
import type { PriceFeed } from "./prices.js";

export interface DemoSellerConfig {
  network: Network;
  /** Hedera accounts that receive each seller's fees. */
  payTo: { forecast: string; volatility: string; liquidity: string };
  feed: PriceFeed;
  mirror: MirrorNode;
  /** ENS-style names; default forecast.etherate.eth and so on. */
  names?: { forecast?: string; volatility?: string; liquidity?: string };
  /** A funded account's EVM address to simulate swaps from, where the pool quoter cannot quote. */
  simulateFrom?: `0x${string}`;
  /** Take fees into this escrow; sellers are then paid by quality when each job settles. */
  escrow?: string;
}

const clamp = (x: unknown, lo: number, hi: number, dflt: number) => {
  const n = typeof x === "number" && Number.isFinite(x) ? x : dflt;
  return Math.min(hi, Math.max(lo, Math.round(n)));
};

const obj = (x: unknown): Record<string, unknown> => (x && typeof x === "object" ? (x as Record<string, unknown>) : {});

/**
 * The demo's paid panel: three seller agents built on the general seller kit.
 * Any other x402 service joins the market the same way.
 */
export function demoSellers(cfg: DemoSellerConfig): SellerSpec[] {
  const name = { forecast: "forecast.etherate.eth", volatility: "volatility.etherate.eth", liquidity: "liquidity.etherate.eth", ...cfg.names };
  return [
    {
      name: name.forecast,
      service: "HBAR/USD price forecast for the next N minutes, from one-minute exchange candles.",
      network: cfg.network,
      payTo: cfg.payTo.forecast,
      price: { asset: "USDC", amount: toUnits("USDC", "0.02") },
      input: "{ horizonMinutes?: number }",
      output:
        "{ price: number; horizonMinutes: number; direction: 'up' | 'down' | 'flat'; expectedChangePct: number; low: number; high: number; confidence: number; asOf: string }",
      measurable: true,
      escrow: cfg.escrow,
      answer: async (_q, input) => forecast(await cfg.feed.candles(61), clamp(obj(input).horizonMinutes, 1, 240, 15)),
    },
    {
      name: name.volatility,
      service: "HBAR realized volatility over the last hour, with a regime and a suggested number of tranches.",
      network: cfg.network,
      payTo: cfg.payTo.volatility,
      price: { asset: "USDC", amount: toUnits("USDC", "0.01") },
      input: "{ horizonMinutes?: number }",
      output:
        "{ horizonMinutes: number; horizonPct: number; annualizedPct: number; regime: 'low' | 'normal' | 'high'; suggestedTranches: number; asOf: string }",
      measurable: true,
      escrow: cfg.escrow,
      answer: async (_q, input) => volatility(await cfg.feed.candles(61), clamp(obj(input).horizonMinutes, 1, 240, 15)),
    },
    {
      name: name.liquidity,
      service: "SaucerSwap price impact for a set of trade sizes, and the largest size that stays under 50 bps.",
      network: cfg.network,
      payTo: cfg.payTo.liquidity,
      price: { asset: "USDC", amount: toUnits("USDC", "0.01") },
      input: "{ sell?: Asset; buy?: Asset; sizes?: string[] /* smallest units of sell */ }",
      output:
        "{ sell: Asset; buy: Asset; points: { sellAmount: string; buyAmount: string; impactBps: number }[]; maxTrancheUnder50bps: string; asOf: string }",
      measurable: false,
      escrow: cfg.escrow,
      answer: async (_q, input) => {
        const i = obj(input);
        const sell = typeof i.sell === "string" ? i.sell : "HBAR";
        const buy = typeof i.buy === "string" ? i.buy : "USDC";
        const sizes = Array.isArray(i.sizes) && i.sizes.length
          ? i.sizes.slice(0, 8).map((s) => BigInt(String(s)))
          : ["10", "50", "100", "250", "500", "1000"].map((h) => toUnits(sell, h));
        return liquidity(async (amount) => (await quoteExactInput(cfg.mirror, cfg.network, { sell, buy, sellAmount: amount, from: cfg.simulateFrom })).buyAmount, { sell, buy, sizes });
      },
    },
  ];
}
