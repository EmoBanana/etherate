import { x402ResourceServer } from "@x402/core/server";
import { paymentMiddleware } from "@x402/express";
import { ExactHederaScheme } from "@x402/hedera/exact/server";
import express from "express";
import { afterAll, describe, expect, it } from "vitest";
import { cardLines } from "../src/core/card.js";
import { SandboxExecutor } from "../src/core/executor.js";
import { preflight } from "../src/core/preflight.js";
import { runSigned } from "../src/core/run.js";
import { Toolset } from "../src/core/toolset.js";
import { bazaarScenario, bazaarTools, buildRequest, discoverBazaar, parseBazaarItem, type BazaarItem } from "../src/market/bazaar.js";
import { Buyer } from "../src/market/buyer.js";
import { FakeFacilitator, fakeSigner, listen } from "./helpers/x402.js";

const oracle = (resource: string) => ({
  resource,
  type: "http",
  x402Version: 2,
  accepts: [{ asset: "0.0.0", extra: { feePayer: "0.0.7162784" }, payTo: "0.0.11716440", amount: "1000000", scheme: "exact", network: "hedera:testnet", maxTimeoutSeconds: 120 }],
  description: "oracle7.lien.eth: price and volatility snapshot for a trading pair",
  serviceName: "oracle7.lien.eth",
  extensions: {
    bazaar: {
      info: { input: { type: "http", method: "GET", pathParams: { pair: "HBAR-USD" } }, output: { type: "json", example: { pair: "HBAR-USD", price: 0.0509, volatility1hAnnualised: 0.41 } } },
      schema: { properties: { input: { properties: { pathParams: { properties: { pair: { enum: ["HBAR-USD", "BTC-USD"] } } } } } } },
    },
  },
});

const vouch = {
  resource: "https://usevouch.fly.dev/v1/price",
  accepts: [{ asset: "0.0.429274", payTo: "0.0.11726403", amount: "3000", scheme: "exact", network: "hedera:testnet" }],
  description: "Verified multi-source market price feed for AI agents (HBAR-USDC, BTC-USD)",
  extensions: {
    bazaar: {
      info: { input: { type: "http", method: "GET", queryParams: { pair: "HBAR-USDC" } } },
      schema: { properties: { input: { properties: { queryParams: { properties: { pair: { enum: ["HBAR-USDC", "BTC-USD"], description: "Trading pair" }, toleranceBps: { type: "integer", description: "Agreement tolerance in basis points (default 50)" } } } } } } },
    },
  },
};

describe("the x402 Bazaar", () => {
  it("reads other agents' listings: price, parameters and an example answer", () => {
    const o = parseBazaarItem(oracle("https://oracle7-production.up.railway.app/quote/:pair"), "hedera:testnet")!;
    expect(o).toMatchObject({ name: "oracle7.lien.eth", method: "GET", payTo: "0.0.11716440", asset: "HBAR", amount: 1_000_000n, pathParams: ["pair"], example: { price: 0.0509 } });
    const v = parseBazaarItem(vouch, "hedera:testnet")!;
    expect(v).toMatchObject({ name: "usevouch.fly.dev", asset: "USDC", amount: 3000n, queryParams: { pair: "one of HBAR-USDC, BTC-USD", toleranceBps: "Agreement tolerance in basis points (default 50)" } });
    expect(buildRequest(o, { pair: "HBAR-USD" })).toEqual({ url: "https://oracle7-production.up.railway.app/quote/HBAR-USD", method: "GET" });
    expect(buildRequest(v, { pair: "HBAR-USDC", toleranceBps: 25 }).url).toBe("https://usevouch.fly.dev/v1/price?pair=HBAR-USDC&toleranceBps=25");
    expect(() => buildRequest(o, {})).toThrow(/needs pair/);
  });

  it("keeps only what can be paid here, at a sane price", async () => {
    const pricey = { ...vouch, resource: "https://x/expensive", accepts: [{ ...vouch.accepts[0], amount: "500000000" }] };
    const elsewhere = { ...vouch, resource: "https://x/base", accepts: [{ ...vouch.accepts[0], network: "eip155:84532" }] };
    const unknownToken = { ...vouch, resource: "https://x/odd", accepts: [{ ...vouch.accepts[0], asset: "0.0.123" }] };
    const f = (async () => new Response(JSON.stringify({ items: [vouch, pricey, elsewhere, unknownToken, vouch] }))) as unknown as typeof fetch;
    const items = await discoverBazaar({ facilitatorUrl: "https://facilitator.test", network: "hedera:testnet", f });
    expect(items.map((i) => i.resource)).toEqual(["https://usevouch.fly.dev/v1/price"]);
  });
});

describe("buying from another team's agent under one signature", () => {
  const servers: { close: () => Promise<void> }[] = [];
  afterAll(async () => {
    await Promise.all(servers.map((s) => s.close()));
  });

  it("dry-runs on the listing's example, then pays the real quote and gets the answer", async () => {
    const facilitator = new FakeFacilitator();
    const app = express();
    const server = new x402ResourceServer(facilitator).register("hedera:testnet", new ExactHederaScheme());
    app.use(
      paymentMiddleware(
        { "GET /quote/HBAR-USD": { accepts: { scheme: "exact", network: "hedera:testnet", payTo: "0.0.11716440", price: { amount: "1000000", asset: "0.0.0" }, maxTimeoutSeconds: 120 }, description: "price", mimeType: "application/json" } },
        server,
      ),
    );
    app.get("/quote/HBAR-USD", (_req, res) => {
      res.json({ pair: "HBAR-USD", price: 0.0512 });
    });
    const srv = await listen(app);
    servers.push(srv);
    const item: BazaarItem = parseBazaarItem(oracle(`${srv.url}/quote/:pair`), "hedera:testnet")!;
    const buyer = new Buyer({ network: "hedera:testnet", signer: fakeSigner });
    const toolset = new Toolset().add(...bazaarTools({ listing: () => [item], buyer }));
    const code = `
      const services = await api.bazaar.list({});
      const oracle = services.find((s) => s.name === "oracle7.lien.eth");
      const q = await api.bazaar.call({ resource: oracle.resource, params: { pair: "HBAR-USD" } });
      return q.price;`;
    const executor = new SandboxExecutor();
    const { card, runs } = await preflight({ executor, toolset, goal: "Get an HBAR price from oracle7", code, scenarios: [{ name: "steady", data: bazaarScenario([item]) }] });
    expect(runs[0]!.value).toBe(0.0509);
    expect(cardLines(card, (id) => (id === "0.0.11716440" ? "oracle7.lien.eth" : id))).toEqual([
      "Goal: Get an HBAR price from oracle7",
      "At most leaves: 0.01 HBAR",
      "At least arrives: nothing",
      "Paid only to: oracle7.lien.eth",
    ]);
    const live = await runSigned({ executor, toolset, card, code });
    expect(live.ok).toBe(true);
    expect(live.value).toBe(0.0512);
    expect(live.steps).toMatchObject([{ status: "done", label: "buy from oracle7.lien.eth (0.01 HBAR)", link: expect.stringContaining("hashscan.io/testnet/transaction/") }]);
    expect(facilitator.settled[0]).toMatchObject({ payTo: "0.0.11716440", amount: "1000000", asset: "0.0.0" });
  });
});

describe("what the Bazaar listing keeps out", () => {
  it("skips sealed, local and plain-HTTP listings, and pages through the rest", async () => {
    const sealed = { ...vouch, resource: "https://x.phala.network/sealed/v1", mimeType: "application/octet-stream" };
    const local = { ...vouch, resource: "http://localhost:3091/v1/chat/completions" };
    const plain = { ...vouch, resource: "http://insecure.example/price" };
    const pages = [[vouch, sealed], [local, plain, { ...vouch, resource: "https://usevouch.fly.dev/v1/other" }]];
    let call = 0;
    const f = (async () => {
      const items = pages[call++] ?? [];
      return new Response(JSON.stringify({ items, pagination: { limit: 2, offset: 0, total: 5 } }));
    }) as unknown as typeof fetch;
    const items = await discoverBazaar({ facilitatorUrl: "https://facilitator.test", network: "hedera:testnet", f });
    expect(items.map((i) => i.resource)).toEqual(["https://usevouch.fly.dev/v1/price", "https://usevouch.fly.dev/v1/other"]);
    expect(call).toBe(2);
  });
});
