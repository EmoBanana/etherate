import { describe, expect, it } from "vitest";
import { buildScenarios, MARKET_PATHS, simulatedQuote } from "../src/agent/scenarios.js";
import { cardLines } from "../src/core/card.js";
import { SandboxExecutor } from "../src/core/executor.js";
import { preflight } from "../src/core/preflight.js";
import { Toolset } from "../src/core/toolset.js";
import { MirrorNode } from "../src/hedera/mirror.js";
import { hederaTools } from "../src/hedera/tools.js";
import { fakeFeed, snapshot } from "./helpers/world.js";

const tools = () => new Toolset().add(...hederaTools({ network: "hedera:testnet", mirror: new MirrorNode("http://mirror.invalid"), feed: fakeFeed() }));
const executor = new SandboxExecutor();

const DCA = `
const tranches = 4;
const each = 25_00000000n;
const bought = [];
for (let i = 0; i < tranches; i++) {
  const q = await api.dex.quote({ sell: "HBAR", buy: "USDC", sellAmount: each });
  const min = q.buyAmount * 99n / 100n;
  const r = await api.dex.swap({ sell: "HBAR", buy: "USDC", sellAmount: each, minBuyAmount: min });
  bought.push(r.bought);
  if (i < tranches - 1) await api.time.sleep({ seconds: 120 });
}
return { bought };
`;

describe("Hedera tools in dry runs", () => {
  it("runs a timed DCA through simulated time and bounds what it can do", async () => {
    const scenarios = buildScenarios(snapshot());
    const t0 = Date.now();
    const { card, runs } = await preflight({ executor, toolset: tools(), goal: "Move 100 HBAR into USDC over six minutes", code: DCA, scenarios });
    expect(Date.now() - t0).toBeLessThan(5_000);
    expect(card.maxOut).toEqual({ HBAR: 100n * 10n ** 8n });
    expect(Object.keys(card.recipients)).toEqual(["0.0.1414040"]);
    expect(card.maxDurationMs).toBe(360_000);
    expect(runs.map((r) => r.elapsedMs)).toEqual(scenarios.map(() => 360_000));
    // Simulated prices move with each world, so each run bought different amounts.
    const rally = runs.find((r) => r.scenario === "rally")!.value as { bought: bigint[] };
    const crash = runs.find((r) => r.scenario === "crash")!.value as { bought: bigint[] };
    expect(rally.bought[3]! > rally.bought[0]!).toBe(true);
    expect(crash.bought[3]! < crash.bought[0]!).toBe(true);
    const lines = cardLines(card, (id) => (id === "0.0.1414040" ? "SaucerSwap" : id));
    expect(lines[0]).toBe("Goal: Move 100 HBAR into USDC over six minutes");
    expect(lines[1]).toBe("At most leaves: 100 HBAR");
    expect(lines[3]).toBe("Paid only to: SaucerSwap");
    expect(lines[4]).toBe("Runs for at most: 6 min");
  });

  it("refuses a swap without a minimum, and fails a swap that would return less", async () => {
    const scenarios = buildScenarios(snapshot(), MARKET_PATHS.slice(0, 1));
    await expect(
      preflight({ executor, toolset: tools(), goal: "g", code: `await api.dex.swap({ sell: "HBAR", buy: "USDC", sellAmount: 1_00000000n, minBuyAmount: 0n });`, scenarios }),
    ).rejects.toThrow(/minBuyAmount must be a bigint above zero/);
    const greedy = `
      try { await api.dex.swap({ sell: "HBAR", buy: "USDC", sellAmount: 10_00000000n, minBuyAmount: 100_000000n }); return "swapped"; }
      catch (e) { return e.message; }`;
    const { runs, card } = await preflight({ executor, toolset: tools(), goal: "g", code: greedy, scenarios });
    expect(runs[0]!.value).toMatch(/^not swapped: SaucerSwap would return 1\.99 USDC, less than the minimum 100 USDC$/);
    // A failed attempt still counts toward what can leave, as it would live.
    expect(card.maxOut).toEqual({ HBAR: 10n * 10n ** 8n });
  });

  it("tracks balances through the run's own writes", async () => {
    const scenarios = buildScenarios(snapshot(), MARKET_PATHS.slice(0, 1));
    const code = `
      const before = await api.wallet.balance({ asset: "HBAR" });
      const q = await api.dex.quote({ sell: "HBAR", buy: "USDC", sellAmount: before / 10n });
      await api.dex.swap({ sell: "HBAR", buy: "USDC", sellAmount: before / 10n, minBuyAmount: q.buyAmount });
      return [before, await api.wallet.balance({ asset: "HBAR" }), await api.wallet.balance({ asset: "USDC" })];`;
    const { runs } = await preflight({ executor, toolset: tools(), goal: "g", code, scenarios });
    expect(runs[0]!.value).toEqual([1_000n * 10n ** 8n, 900n * 10n ** 8n, 5_000_000n + 19_500_000n]);
  });

  it("keeps plans off the real clock", async () => {
    const scenarios = buildScenarios(snapshot(), MARKET_PATHS.slice(0, 1));
    await expect(preflight({ executor, toolset: tools(), goal: "g", code: `return Date.now();`, scenarios })).rejects.toThrow(/api\.time\.now/);
    const ok = await preflight({ executor, toolset: tools(), goal: "g", code: `const t = await api.time.now(); return new Date(t).toISOString();`, scenarios });
    expect(ok.runs[0]!.value).toBe("2026-12-05T12:00:00.000Z");
  });

  it("caps a single sleep", async () => {
    const scenarios = buildScenarios(snapshot(), MARKET_PATHS.slice(0, 1));
    await expect(preflight({ executor, toolset: tools(), goal: "g", code: `await api.time.sleep({ seconds: 7200 });`, scenarios })).rejects.toThrow(/at most 3600 seconds/);
  });
});

describe("simulated worlds", () => {
  it("prices swaps from the live curve and moves them with the path", () => {
    const snap = snapshot();
    const steady = simulatedQuote(snap, MARKET_PATHS[0]!);
    const crash = simulatedQuote(snap, MARKET_PATHS.find((p) => p.name === "crash")!);
    const q = { sell: "HBAR", buy: "USDC", sellAmount: 10n * 10n ** 8n };
    expect(steady(q, { now: snap.at, elapsedMs: 0 }).buyAmount).toBe(1_990_000n);
    // Between live sizes the output is interpolated: 55 HBAR sits between 10 and 100.
    const mid = steady({ ...q, sellAmount: 55n * 10n ** 8n }, { now: snap.at, elapsedMs: 0 }).buyAmount;
    expect(mid > 10_700_000n && mid < 10_900_000n).toBe(true);
    // 15% lower after the crash, rounded down.
    const after = crash(q, { now: snap.at + 600_000, elapsedMs: 600_000 }).buyAmount;
    expect(after >= 1_691_499n && after <= 1_691_500n).toBe(true);
  });

  it("does not overstate a thin pool whose output flattens out", () => {
    // Testnet SaucerSwap: 10 HBAR and 100 HBAR both fetch about 0.27 USDC.
    const snap = snapshot({ venue: [{ sell: "HBAR", buy: "USDC", fee: 1500, points: [{ sellAmount: 10n * 10n ** 8n, buyAmount: 267_770n }, { sellAmount: 100n * 10n ** 8n, buyAmount: 270_000n }] }] });
    const steady = simulatedQuote(snap, MARKET_PATHS[0]!);
    const out = steady({ sell: "HBAR", buy: "USDC", sellAmount: 15n * 10n ** 8n }, { now: snap.at, elapsedMs: 0 }).buyAmount;
    expect(out >= 267_000n && out <= 268_500n).toBe(true);
  });

  it("simulates the demo sellers from each world's candles, and misleads in one", async () => {
    const snap = snapshot();
    const scenarios = buildScenarios(snap);
    const ask = (name: string, seller: string, elapsedMs: number) =>
      (scenarios.find((s) => s.name === name)!.data["agents.ask"] as (a: unknown, at: unknown) => { answer: unknown })(
        { seller, question: "?", input: { horizonMinutes: 15 } },
        { now: snap.at + elapsedMs, elapsedMs },
      ).answer as Record<string, unknown>;
    snap.sellerQuotes.set("forecast.etherate.eth", { url: "x", network: "hedera:testnet", asset: "USDC", amount: 20_000n, payTo: "0.0.5001", requirements: {} as never, paymentRequired: {} as never });
    expect(ask("crash", "forecast.etherate.eth", 300_000).direction).toBe("down");
    expect(ask("crash, sellers wrong", "forecast.etherate.eth", 300_000).direction).toBe("up");
  });
});

describe("the planner's worked example", () => {
  it("runs in every simulated world with real tools, sellers included", async () => {
    const { EXAMPLE_PLAN } = await import("../src/agent/snapshot.js");
    const { SellerDirectory } = await import("../src/market/directory.js");
    const { marketTools } = await import("../src/market/tools.js");
    const { TrackRecord } = await import("../src/market/track.js");
    const { Buyer } = await import("../src/market/buyer.js");
    const { sellerApp } = await import("../src/market/seller.js");
    const { FakeFacilitator, fakeSigner, listen } = await import("./helpers/x402.js");
    const srv = await listen(
      sellerApp(
        {
          name: "forecast.etherate.eth",
          service: "HBAR price forecast",
          network: "hedera:testnet",
          payTo: "0.0.5001",
          price: { asset: "USDC", amount: 20_000n },
          input: "{ horizonMinutes?: number }",
          output: "{ direction: 'up' | 'down' | 'flat'; confidence: number }",
          measurable: true,
          answer: async () => ({}),
        },
        new FakeFacilitator(),
      ),
    );
    try {
      const directory = new SellerDirectory([{ name: "forecast.etherate.eth", url: srv.url }]);
      await directory.refresh();
      const quote = await new Buyer({ network: "hedera:testnet", signer: fakeSigner }).quote(directory.askUrl("forecast.etherate.eth"));
      const toolset = new Toolset().add(
        ...hederaTools({ network: "hedera:testnet", mirror: new MirrorNode("http://mirror.invalid"), feed: fakeFeed() }),
        ...marketTools({ directory, track: new TrackRecord() }),
      );
      const scenarios = buildScenarios(snapshot({ sellerQuotes: new Map([["forecast.etherate.eth", quote]]) }));
      const { card, runs } = await preflight({ executor, toolset, goal: "Sell 20 HBAR in two halves", code: EXAMPLE_PLAN, scenarios });
      expect(runs).toHaveLength(6);
      expect(card.maxOut).toEqual({ HBAR: 20n * 10n ** 8n, USDC: 20_000n });
      expect(Object.keys(card.recipients).sort()).toEqual(["0.0.1414040", "0.0.5001"]);
      // In the world where the forecaster lies about a rise during a crash, the plan waits first.
      const wrong = runs.find((r) => r.scenario === "crash, sellers wrong")!;
      expect(wrong.elapsedMs).toBe(600_000);
      expect(runs.find((r) => r.scenario === "crash")!.elapsedMs).toBe(300_000);
    } finally {
      await srv.close();
    }
  });
});
