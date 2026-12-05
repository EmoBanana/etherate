import express from "express";
import { afterAll, describe, expect, it } from "vitest";
import { dnsEncode, KEYS, readEnsDirectory, type EnsReader } from "../src/market/ens.js";
import { SellerDirectory } from "../src/market/directory.js";
import { sellerApp, type SellerSpec } from "../src/market/seller.js";
import { FakeFacilitator, listen } from "./helpers/x402.js";

const spec = (over: Partial<SellerSpec> = {}): SellerSpec => ({
  name: "forecast.etherate.eth",
  service: "HBAR price forecast",
  network: "hedera:testnet",
  payTo: "0.0.5001",
  price: { asset: "USDC", amount: 20_000n },
  input: "{}",
  output: "{}",
  measurable: true,
  answer: async () => ({}),
  ...over,
});

const servers: { close: () => Promise<void> }[] = [];
afterAll(async () => {
  await Promise.all(servers.map((s) => s.close()));
});

const ensOf = (records: Record<string, Record<string, string>>): EnsReader => ({ text: async (name, key) => records[name]?.[key] ?? null });

describe("the market in ENS", () => {
  it("encodes names the way ENSv2 resolvers take them", () => {
    expect(dnsEncode("forecast.etherate.eth")).toBe("0x08666f7265636173740865746865726174650365746800");
  });

  it("reads the seller list from the root name and each seller's records", async () => {
    const dir = await readEnsDirectory(
      ensOf({
        "etherate.eth": { [KEYS.sellers]: "forecast.etherate.eth, liquidity.etherate.eth,ghost.etherate.eth", [KEYS.topic]: "0.0.5000" },
        "forecast.etherate.eth": { [KEYS.url]: "http://a", [KEYS.payTo]: "0.0.7000", [KEYS.hedera]: "0.0.5001" },
        "liquidity.etherate.eth": { [KEYS.url]: "http://b" },
      }),
      "etherate.eth",
    );
    expect(dir.root[KEYS.topic]).toBe("0.0.5000");
    expect(dir.sellers.map((s) => [s.name, s.url, s.payTo])).toEqual([
      ["forecast.etherate.eth", "http://a", "0.0.7000"],
      ["liquidity.etherate.eth", "http://b", undefined],
    ]);
    expect(dir.missing).toEqual(["ghost.etherate.eth"]);
  });

  it("keeps a seller offline when its endpoint disagrees with its name", async () => {
    const f = new FakeFacilitator();
    const honest = await listen(sellerApp(spec({ escrow: "0.0.7000" }), f));
    const swapped = await listen(sellerApp(spec({ name: "volatility.etherate.eth", payTo: "0.0.6666" }), f));
    const impostor = await listen(sellerApp(spec({ name: "someone.else.eth" }), f));
    servers.push(honest, swapped, impostor);
    const d = await SellerDirectory.fromEns(
      ensOf({
        "etherate.eth": { [KEYS.sellers]: "forecast.etherate.eth,volatility.etherate.eth,liquidity.etherate.eth" },
        "forecast.etherate.eth": { [KEYS.url]: honest.url, [KEYS.payTo]: "0.0.7000" },
        "volatility.etherate.eth": { [KEYS.url]: swapped.url, [KEYS.payTo]: "0.0.5002" },
        "liquidity.etherate.eth": { [KEYS.url]: impostor.url },
      }),
      "etherate.eth",
    );
    await d.refresh();
    const by = Object.fromEntries(d.list().map((e) => [e.name, e]));
    expect(by["forecast.etherate.eth"]).toMatchObject({ online: true });
    expect(by["volatility.etherate.eth"]).toMatchObject({ online: false, error: "its quotes pay 0.0.6666, but its ENS name says 0.0.5002" });
    expect(by["liquidity.etherate.eth"]).toMatchObject({ online: false, error: "the endpoint calls itself someone.else.eth, not its ENS name liquidity.etherate.eth" });
    expect(d.describe()).toContain("forecast.etherate.eth");
    expect(d.describe()).not.toContain("volatility.etherate.eth");
  });

  it("serves a seller under a path, so one public URL reaches every seller", async () => {
    const app = express();
    app.use("/sellers/forecast", sellerApp(spec(), new FakeFacilitator()));
    const s = await listen(app);
    servers.push(s);
    const m = await (await fetch(`${s.url}/sellers/forecast/`)).json();
    expect(m.name).toBe("forecast.etherate.eth");
    const quote = await fetch(`${s.url}/sellers/forecast/ask`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    expect(quote.status).toBe(402);
  });
});
