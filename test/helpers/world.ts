import type { MarketSnapshot } from "../../src/agent/scenarios.js";
import type { Candle, PriceFeed } from "../../src/demo/prices.js";

/** Flat-ish real history: 120 one-minute candles ending at `at`. */
export function history(at: number, price = 0.2): Candle[] {
  const end = Math.floor(at / 60_000) * 60;
  return Array.from({ length: 120 }, (_, i) => {
    const t = end - (119 - i) * 60;
    const c = price * (1 + 0.001 * Math.sin(i / 5));
    return { t, o: c, h: c * 1.0005, l: c * 0.9995, c, v: 100 };
  });
}

export function snapshot(over: Partial<MarketSnapshot> = {}): MarketSnapshot {
  const at = Date.UTC(2026, 11, 5, 12, 0, 0);
  return {
    at,
    price: 0.2,
    priceSource: "test",
    history: history(at),
    balances: { HBAR: 1_000n * 10n ** 8n, USDC: 5_000_000n },
    // 10 HBAR -> 1.99 USDC, 100 HBAR -> 19.5 USDC, 1000 HBAR -> 180 USDC
    venue: [
      {
        sell: "HBAR",
        buy: "USDC",
        fee: 1500,
        points: [
          { sellAmount: 10n * 10n ** 8n, buyAmount: 1_990_000n },
          { sellAmount: 100n * 10n ** 8n, buyAmount: 19_500_000n },
          { sellAmount: 1000n * 10n ** 8n, buyAmount: 180_000_000n },
        ],
      },
    ],
    sellerQuotes: new Map(),
    sellerExamples: new Map(),
    demoSellers: { forecast: "forecast.etherate.eth", volatility: "volatility.etherate.eth", liquidity: "liquidity.etherate.eth" },
    ...over,
  };
}

export const fakeFeed = (at = Date.now(), price = 0.2): PriceFeed => ({ source: "test", candles: async (n) => history(at, price).slice(-n) });
