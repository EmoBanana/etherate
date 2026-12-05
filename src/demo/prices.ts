/** One-minute candles, oldest first. Prices in the quote currency (USD). */
export interface Candle {
  t: number; // unix seconds, start of the minute
  o: number;
  h: number;
  l: number;
  c: number;
  v: number;
}

export interface PriceFeed {
  source: string;
  /** The most recent `limit` one-minute candles, oldest first. */
  candles(limit: number): Promise<Candle[]>;
}

const UA = { "user-agent": "etherate/0.1", accept: "application/json" };

/** Coinbase Exchange public candles: [time, low, high, open, close, volume], newest first. */
export function coinbaseFeed(product = "HBAR-USD", f: typeof fetch = fetch): PriceFeed {
  return {
    source: `coinbase:${product}`,
    async candles(limit) {
      const res = await f(`https://api.exchange.coinbase.com/products/${product}/candles?granularity=60`, { headers: UA });
      if (!res.ok) throw new Error(`coinbase returned ${res.status}`);
      const rows = (await res.json()) as number[][];
      return rows
        .slice(0, limit)
        .map((r) => ({ t: r[0]!, l: r[1]!, h: r[2]!, o: r[3]!, c: r[4]!, v: r[5]! }))
        .reverse();
    },
  };
}

/** OKX public candles: { data: [[ts ms, o, h, l, c, vol, ...], ...] }, newest first. */
export function okxFeed(instId = "HBAR-USDT", f: typeof fetch = fetch): PriceFeed {
  return {
    source: `okx:${instId}`,
    async candles(limit) {
      const res = await f(`https://www.okx.com/api/v5/market/candles?instId=${instId}&bar=1m&limit=${Math.min(limit, 300)}`, { headers: UA });
      if (!res.ok) throw new Error(`okx returned ${res.status}`);
      const body = (await res.json()) as { code?: string; msg?: string; data?: string[][] };
      if (body.code !== "0" || !body.data) throw new Error(`okx error ${body.code}: ${body.msg ?? ""}`);
      return body.data
        .map((r) => ({ t: Math.floor(Number(r[0]) / 1000), o: Number(r[1]), h: Number(r[2]), l: Number(r[3]), c: Number(r[4]), v: Number(r[5]) }))
        .reverse();
    },
  };
}

/** Try each feed in turn. */
export function fallbackFeed(...feeds: PriceFeed[]): PriceFeed {
  return {
    source: feeds.map((f) => f.source).join(" | "),
    async candles(limit) {
      const errors: string[] = [];
      for (const feed of feeds) {
        try {
          const c = await feed.candles(limit);
          if (c.length > 0) return c;
          errors.push(`${feed.source}: no candles`);
        } catch (err) {
          errors.push(`${feed.source}: ${(err as Error).message}`);
        }
      }
      throw new Error(`no price feed answered (${errors.join("; ")})`);
    },
  };
}

export function defaultFeed(f: typeof fetch = fetch): PriceFeed {
  return fallbackFeed(coinbaseFeed("HBAR-USD", f), okxFeed("HBAR-USDT", f));
}
