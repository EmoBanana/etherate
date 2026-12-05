import { describe, expect, it } from "vitest";
import { forecast, liquidity, volatility } from "../src/demo/analytics.js";
import { coinbaseFeed, fallbackFeed, okxFeed, type Candle } from "../src/demo/prices.js";

const series = (n: number, f: (i: number) => number): Candle[] =>
  Array.from({ length: n }, (_, i) => {
    const c = f(i);
    return { t: 1_700_000_000 + i * 60, o: c, h: c, l: c, c, v: 1 };
  });
// Small deterministic wiggle so volatility is never zero.
const wiggle = (i: number) => 1 + 0.0008 * Math.sin(i * 1.7);

describe("demo analytics", () => {
  it("calls a steady climb up and a steady slide down", () => {
    expect(forecast(series(61, (i) => 0.06 * (1 + 0.001 * i) * wiggle(i))).direction).toBe("up");
    expect(forecast(series(61, (i) => 0.06 * (1 - 0.001 * i) * wiggle(i))).direction).toBe("down");
  });

  it("calls noise flat", () => {
    const f = forecast(series(61, (i) => 0.06 * wiggle(i)));
    expect(f.direction).toBe("flat");
    expect(f.low).toBeLessThan(f.price);
    expect(f.high).toBeGreaterThan(f.price);
  });

  it("sorts volatility into regimes and suggests tranches", () => {
    const calm = volatility(series(61, (i) => 0.06 * (1 + 0.00002 * Math.sin(i))));
    const wild = volatility(series(61, (i) => 0.06 * (1 + 0.01 * Math.sin(i * 2.3))));
    expect(calm.regime).toBe("low");
    expect(calm.suggestedTranches).toBe(1);
    expect(wild.regime).toBe("high");
    expect(wild.suggestedTranches).toBe(4);
  });

  it("finds the largest trade that stays under 50 bps of impact", async () => {
    // Output rate falls 0.1% for every 100 HBAR sold. Amounts in tinybars and USDC units.
    const quote = async (tinybars: bigint) => {
      const hbar = Number(tinybars) / 1e8;
      return BigInt(Math.floor(hbar * 0.06 * 1e6 * (1 - 0.001 * (hbar / 100))));
    };
    const sizes = [10n, 100n, 400n, 1000n].map((h) => h * 100_000_000n);
    const l = await liquidity(quote, { sell: "HBAR", buy: "USDC", sizes });
    expect(l.points.map((p) => p.impactBps)).toEqual([0, 9, 39, 99]);
    expect(l.maxTrancheUnder50bps).toBe((400n * 100_000_000n).toString());
  });
});

describe("price feeds", () => {
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

  it("reads Coinbase candles oldest first", async () => {
    const f = (async () => json([[120, 1, 3, 2, 2.5, 10], [60, 1, 2, 1.5, 1.8, 5]])) as typeof fetch;
    expect(await coinbaseFeed("HBAR-USD", f).candles(10)).toEqual([
      { t: 60, l: 1, h: 2, o: 1.5, c: 1.8, v: 5 },
      { t: 120, l: 1, h: 3, o: 2, c: 2.5, v: 10 },
    ]);
  });

  it("reads OKX candles oldest first", async () => {
    const f = (async () => json({ code: "0", data: [["120000", "2", "3", "1", "2.5", "10"], ["60000", "1.5", "2", "1", "1.8", "5"]] })) as typeof fetch;
    expect((await okxFeed("HBAR-USDT", f).candles(10)).map((c) => [c.t, c.c])).toEqual([[60, 1.8], [120, 2.5]]);
  });

  it("falls back to the next feed", async () => {
    const down = coinbaseFeed("HBAR-USD", (async () => json({}, 503)) as typeof fetch);
    const up = okxFeed("HBAR-USDT", (async () => json({ code: "0", data: [["60000", "1", "1", "1", "1", "1"]] })) as typeof fetch);
    expect(await fallbackFeed(down, up).candles(5)).toHaveLength(1);
  });
});
