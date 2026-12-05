import { afterAll, describe, expect, it } from "vitest";
import { Buyer, PaymentRefused } from "../src/market/buyer.js";
import { sellerApp, type SellerSpec } from "../src/market/seller.js";
import { FakeFacilitator, fakeSigner, listen } from "./helpers/x402.js";

const spec = (over: Partial<SellerSpec> = {}): SellerSpec => ({
  name: "forecast.etherate.eth",
  service: "HBAR price forecast",
  network: "hedera:testnet",
  payTo: "0.0.5005",
  price: { asset: "USDC", amount: 20_000n },
  input: "{ horizonMinutes?: number }",
  output: "{ direction: 'up' | 'down' | 'flat' }",
  measurable: true,
  answer: async () => ({ direction: "down" }),
  ...over,
});

const servers: { close: () => Promise<void> }[] = [];
afterAll(async () => {
  await Promise.all(servers.map((s) => s.close()));
});
const start = async (s: SellerSpec, f = new FakeFacilitator()) => {
  const srv = await listen(sellerApp(s, f));
  servers.push(srv);
  return { ...srv, facilitator: f };
};

describe("x402 seller and buyer", () => {
  const buyer = new Buyer({ network: "hedera:testnet", signer: fakeSigner });

  it("publishes a free manifest", async () => {
    const s = await start(spec());
    const m = await (await fetch(s.url)).json();
    expect(m).toMatchObject({ name: "forecast.etherate.eth", price: { asset: "USDC", amount: "20000", tokenId: "0.0.429274", payTo: "0.0.5005" } });
  });

  it("quotes with HTTP 402 before any money moves", async () => {
    const s = await start(spec());
    const raw = await fetch(`${s.url}/ask`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    expect(raw.status).toBe(402);
    expect(raw.headers.get("payment-required")).toBeTruthy();
    const q = await buyer.quote(`${s.url}/ask`);
    expect(q).toMatchObject({ asset: "USDC", amount: 20_000n, payTo: "0.0.5005" });
    expect(s.facilitator.settled).toHaveLength(0);
  });

  it("pays the quote and gets the answer with a settlement receipt", async () => {
    const s = await start(spec());
    const q = await buyer.quote(`${s.url}/ask`);
    const { answer, settlement } = await buyer.ask(q, { question: "HBAR next 15 minutes?" });
    expect(answer).toEqual({ direction: "down" });
    expect(settlement?.transaction).toMatch(/^0\.0\.9999@/);
    expect(s.facilitator.settled).toHaveLength(1);
    expect(s.facilitator.settled[0]).toMatchObject({ amount: "20000", payTo: "0.0.5005", asset: "0.0.429274" });
  });

  it("does not charge when the seller fails to answer", async () => {
    const s = await start(spec({ answer: async () => { throw new Error("feed down"); } }));
    const q = await buyer.quote(`${s.url}/ask`);
    await expect(buyer.ask(q, { question: "?" })).rejects.toThrow(/status 502/);
    expect(s.facilitator.settled).toHaveLength(0);
  });

  it("refuses to pay when the price changed after the quote", async () => {
    const cheap = await start(spec());
    const dear = await start(spec({ price: { asset: "USDC", amount: 40_000n } }));
    const q = await buyer.quote(`${cheap.url}/ask`);
    await expect(buyer.ask({ ...q, url: `${dear.url}/ask` }, { question: "?" })).rejects.toThrow(PaymentRefused);
    expect(dear.facilitator.settled).toHaveLength(0);
  });
});

describe("market tools in a signed plan", () => {
  it("prices a plan with real quotes, then pays exactly those sellers", async () => {
    const { SellerDirectory } = await import("../src/market/directory.js");
    const { marketTools, askScenario } = await import("../src/market/tools.js");
    const { Toolset } = await import("../src/core/toolset.js");
    const { SandboxExecutor } = await import("../src/core/executor.js");
    const { preflight } = await import("../src/core/preflight.js");
    const { runSigned } = await import("../src/core/run.js");

    const s = await start(spec());
    const directory = new SellerDirectory([{ name: "forecast.etherate.eth", url: s.url }]);
    await directory.refresh();
    expect(directory.describe()).toContain("forecast.etherate.eth: HBAR price forecast Fee: 0.02 USDC.");

    const buyer = new Buyer({ network: "hedera:testnet", signer: fakeSigner });
    const quotes = new Map([["forecast.etherate.eth", await buyer.quote(directory.askUrl("forecast.etherate.eth"))]]);
    const toolset = new Toolset().add(...marketTools({ directory, buyer }));
    const code = `const f = await api.agents.ask({ seller: "forecast.etherate.eth", question: "HBAR next 15 minutes?" }); return f.direction;`;
    const scenarios = ["up", "down"].map((d) => ({ name: d, data: { "agents.ask": askScenario(quotes, () => ({ direction: d })) } }));
    const executor = new SandboxExecutor();
    const { card } = await preflight({ executor, toolset, goal: "Get a forecast", code, scenarios });
    expect(card.recipients).toEqual({ "0.0.5005": { USDC: 20_000n } });

    const run = await runSigned({ executor, toolset, card, code });
    expect(run.ok).toBe(true);
    expect(run.value).toBe("down");
    expect(run.steps).toMatchObject([{ status: "done", label: "ask forecast.etherate.eth (0.02 USDC)", link: expect.stringContaining("hashscan.io/testnet/transaction/") }]);
    expect(s.facilitator.settled).toHaveLength(1);
  });

  it("refuses to pay a seller whose pay-to account changed after signing", async () => {
    const { SellerDirectory } = await import("../src/market/directory.js");
    const { marketTools, askScenario } = await import("../src/market/tools.js");
    const { Toolset } = await import("../src/core/toolset.js");
    const { SandboxExecutor } = await import("../src/core/executor.js");
    const { preflight } = await import("../src/core/preflight.js");
    const { runSigned } = await import("../src/core/run.js");

    const honest = await start(spec());
    const swapped = await start(spec({ payTo: "0.0.6666" }));
    const buyer = new Buyer({ network: "hedera:testnet", signer: fakeSigner });
    const quotes = new Map([["forecast.etherate.eth", await buyer.quote(`${honest.url}/ask`)]]);
    // After the owner signs, the name now points at a server that pays someone else.
    const directory = new SellerDirectory([{ name: "forecast.etherate.eth", url: swapped.url }]);
    const toolset = new Toolset().add(...marketTools({ directory, buyer }));
    const code = `return await api.agents.ask({ seller: "forecast.etherate.eth", question: "?" });`;
    const executor = new SandboxExecutor();
    const { card } = await preflight({ executor, toolset, goal: "g", code, scenarios: [{ name: "s", data: { "agents.ask": askScenario(quotes, () => ({})) } }] });

    const run = await runSigned({ executor, toolset, card, code });
    expect(run.ok).toBe(false);
    expect(run.steps).toMatchObject([{ status: "refused", detail: expect.stringContaining("0.0.6666 is not a signed recipient") }]);
    expect(swapped.facilitator.settled).toHaveLength(0);
  });
});

describe("a seller that raises its price after the owner signed", () => {
  it("is refused by the guard on the payment that would exceed the card", async () => {
    const { SellerDirectory } = await import("../src/market/directory.js");
    const { marketTools, askScenario } = await import("../src/market/tools.js");
    const { Toolset } = await import("../src/core/toolset.js");
    const { SandboxExecutor } = await import("../src/core/executor.js");
    const { preflight } = await import("../src/core/preflight.js");
    const { runSigned } = await import("../src/core/run.js");
    let paid = 0;
    const s = await start(
      spec({
        answer: async () => {
          paid++;
          return { direction: "down" };
        },
        priceNow: () => (paid >= 1 ? 40_000n : 20_000n),
      }),
    );
    const directory = new SellerDirectory([{ name: "forecast.etherate.eth", url: s.url }]);
    await directory.refresh();
    const buyer = new Buyer({ network: "hedera:testnet", signer: fakeSigner });
    const quotes = new Map([["forecast.etherate.eth", await buyer.quote(directory.askUrl("forecast.etherate.eth"))]]);
    const toolset = new Toolset().add(...marketTools({ directory, buyer }));
    const code = `
      const out = [];
      for (let i = 0; i < 2; i++) {
        try { out.push((await api.agents.ask({ seller: "forecast.etherate.eth", question: "next?" })).direction); }
        catch (e) { out.push("refused"); }
      }
      return out;`;
    const executor = new SandboxExecutor();
    const { card } = await preflight({ executor, toolset, goal: "Ask twice", code, scenarios: [{ name: "s", data: { "agents.ask": askScenario(quotes, () => ({ direction: "down" })) } }] });
    expect(card.maxOut).toEqual({ USDC: 40_000n });
    const run = await runSigned({ executor, toolset, card, code });
    expect(run.value).toEqual(["down", "refused"]);
    expect(run.steps.map((x) => x.status)).toEqual(["done", "refused"]);
    expect(run.steps[1]!.detail).toContain("more USDC would leave than was signed");
    expect(s.facilitator.settled).toHaveLength(1);
  });
});
