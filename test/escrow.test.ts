import { afterAll, describe, expect, it } from "vitest";
import { MemoryLog } from "../src/audit/log.js";
import { SandboxExecutor } from "../src/core/executor.js";
import { Toolset } from "../src/core/toolset.js";
import { JobService } from "../src/jobs/service.js";
import { jobView } from "../src/jobs/view.js";
import { Buyer } from "../src/market/buyer.js";
import { SellerDirectory } from "../src/market/directory.js";
import { planSettlement, settlementTransaction, SettlementStore, type Settlement, type SettlementPlan } from "../src/market/escrow.js";
import { sellerApp, type SellerSpec } from "../src/market/seller.js";
import { marketTools } from "../src/market/tools.js";
import { TrackRecord } from "../src/market/track.js";
import { jurors } from "./helpers/jobs.js";
import { fakeFeed, snapshot } from "./helpers/world.js";
import { FakeFacilitator, fakeSigner, listen } from "./helpers/x402.js";

const base = (deposits: Settlement["deposits"]): Settlement => ({
  job: "j1",
  status: "waiting",
  createdAt: 0,
  settleAfter: 0,
  escrow: "0.0.7000",
  agent: "0.0.11730923",
  treasury: "0.0.7001",
  feeBps: 1000,
  deposits,
});

describe("paying sellers by quality", () => {
  it("splits escrow by score and verdict, takes Etherate's cut and refunds the rest", () => {
    const track = new TrackRecord();
    const right = track.add("forecast.etherate.eth", { direction: "up", price: 0.2, low: 0.19, high: 0.21, horizonMinutes: 15 }, 0)!;
    const half = track.add("volatility.etherate.eth", { horizonPct: 0.5, horizonMinutes: 15 }, 0)!;
    Object.assign(track.get(right.id)!, { score: 1 });
    Object.assign(track.get(half.id)!, { score: 0.5 });
    const s = base([
      { seller: "forecast.etherate.eth", beneficiary: "0.0.5001", asset: "USDC", amount: 20_000n, measurable: true, record: right.id },
      { seller: "volatility.etherate.eth", beneficiary: "0.0.5002", asset: "USDC", amount: 10_000n, measurable: true, record: half.id },
      { seller: "liquidity.etherate.eth", beneficiary: "0.0.5003", asset: "USDC", amount: 10_000n, measurable: false, verdict: "fail" },
      { seller: "other.eth", beneficiary: "0.0.5004", asset: "USDC", amount: 10_000n, measurable: false },
    ]);
    const plan = planSettlement(s, track, 1)!;
    expect(plan.payouts.map((p) => [p.seller, p.amount, p.quality])).toEqual([
      ["forecast.etherate.eth", 18_000n, 1],
      ["volatility.etherate.eth", 4_500n, 0.5],
      ["liquidity.etherate.eth", 0n, 0],
      ["other.eth", 9_000n, 1],
    ]);
    expect(plan.fee).toEqual({ USDC: 3_500n });
    expect(plan.refund).toEqual({ USDC: 15_000n });
    expect(plan.total).toEqual({ USDC: 50_000n });

    // One transfer: escrow pays everyone at once.
    const tx = settlementTransaction("hedera:testnet", s, plan);
    const moves = new Map<string, string>();
    for (const [, accounts] of tx.tokenTransfers) for (const [acct, amount] of accounts) moves.set(acct.toString(), amount.toString());
    expect(Object.fromEntries(moves)).toEqual({
      "0.0.7000": "-50000",
      "0.0.5001": "18000",
      "0.0.5002": "4500",
      "0.0.5004": "9000",
      "0.0.7001": "3500",
      "0.0.11730923": "15000",
    });
  });

  it("waits while an answer cannot be judged yet, then pays half if it never can", () => {
    const track = new TrackRecord();
    const r = track.add("forecast.etherate.eth", { direction: "up", price: 0.2, low: 0.19, high: 0.21, horizonMinutes: 15 }, 0)!;
    const s = base([{ seller: "forecast.etherate.eth", beneficiary: "0.0.5001", asset: "USDC", amount: 20_000n, measurable: true, record: r.id }]);
    expect(planSettlement(s, track, 10 * 60_000)).toBeNull();
    const late = planSettlement(s, track, 3 * 3_600_000)!;
    expect(late.payouts[0]).toMatchObject({ amount: 9_000n, quality: 0.5, why: "could not be scored in time; paid half" });
  });

  it("refuses a settlement Hedera could not take in one transfer", () => {
    const deposits = Array.from({ length: 10 }, (_, i) => ({ seller: `s${i}`, beneficiary: `0.0.${6000 + i}`, asset: "USDC", amount: 1_000n, measurable: false }));
    const s = base(deposits);
    expect(() => settlementTransaction("hedera:testnet", s, planSettlement(s, undefined)!)).toThrow(/Hedera allows 10 per transfer/);
  });
});

describe("a job whose sellers are paid from escrow", () => {
  const servers: { close: () => Promise<void> }[] = [];
  afterAll(async () => {
    await Promise.all(servers.map((s) => s.close()));
  });

  it("escrows the fee during the run and settles it by score afterwards", async () => {
    const facilitator = new FakeFacilitator();
    const spec: SellerSpec = {
      name: "forecast.etherate.eth",
      service: "HBAR price forecast",
      network: "hedera:testnet",
      payTo: "0.0.5001",
      escrow: "0.0.7000",
      price: { asset: "USDC", amount: 20_000n },
      input: "{ horizonMinutes?: number }",
      output: "{ direction: 'up' | 'down' | 'flat' }",
      measurable: true,
      answer: async () => ({ price: 0.2, horizonMinutes: 15, direction: "up", expectedChangePct: 0.4, low: 0.199, high: 0.203, confidence: 0.6, asOf: new Date().toISOString() }),
    };
    const srv = await listen(sellerApp(spec, facilitator));
    servers.push(srv);
    const manifest = await (await fetch(srv.url)).json();
    expect(manifest).toMatchObject({ price: { payTo: "0.0.7000" }, settlement: { mode: "escrow", escrow: "0.0.7000", beneficiary: "0.0.5001" } });

    const directory = new SellerDirectory([{ name: spec.name, url: srv.url }]);
    await directory.refresh();
    const buyer = new Buyer({ network: "hedera:testnet", signer: fakeSigner });
    const quote = await buyer.quote(directory.askUrl(spec.name));
    const track = new TrackRecord();
    const store = new SettlementStore();
    const executed: SettlementPlan[] = [];
    const svc = new JobService({
      network: "hedera:testnet",
      executor: new SandboxExecutor(),
      tools: (hooks) => new Toolset().add(...marketTools({ directory, buyer, onPurchase: hooks.onPurchase, track })),
      planner: async () => '```js\nconst f = await api.agents.ask({ seller: "forecast.etherate.eth", question: "HBAR next 15 minutes?", input: { horizonMinutes: 15 } });\nreturn f.direction;\n```',
      seats: jurors(),
      directory,
      snapshot: async () => snapshot({ sellerQuotes: new Map([[spec.name, quote]]) }),
      describe: () => "test",
      audit: () => new MemoryLog(),
      name: (id) => (id === "0.0.7000" ? "escrow (sellers paid by quality)" : id),
      feed: fakeFeed(),
      track,
      escrow: {
        account: "0.0.7000",
        agent: "0.0.11730923",
        treasury: "0.0.7001",
        feeBps: 1000,
        store,
        execute: async (_s, plan) => {
          executed.push(plan);
          return { txId: "0.0.11730923@1796480000.000000001", link: "x" };
        },
      },
    });

    const job = svc.create("Buy one forecast", { planCheck: false });
    const ready = await svc.waitFor(job.id, ["awaiting_signature", "failed"]);
    expect(ready.cardLines).toContain("Paid only to: escrow (sellers paid by quality)");
    svc.approve(job.id);
    const done = await svc.waitFor(job.id, ["completed", "failed"]);
    expect(done.status).toBe("completed");
    expect(facilitator.settled[0]).toMatchObject({ payTo: "0.0.7000", amount: "20000" });

    const waiting = svc.settlement(job.id)!;
    expect(waiting).toMatchObject({ status: "waiting", deposits: [{ seller: spec.name, beneficiary: "0.0.5001", amount: 20_000n, measurable: true }] });
    expect(waiting.settleAfter).toBeGreaterThan(Date.now() + 14 * 60_000);
    expect(await svc.settleDue()).toEqual([]);

    // The horizon passes and the forecast turns out right.
    Object.assign(track.get(waiting.deposits[0]!.record!)!, { score: 1 });
    const settled = await svc.settleDue(waiting.settleAfter + 1);
    expect(settled).toHaveLength(1);
    expect(executed[0]!.payouts[0]).toMatchObject({ to: "0.0.5001", amount: 18_000n, quality: 1 });
    expect(executed[0]!.fee).toEqual({ USDC: 2_000n });

    const view = jobView(done, { network: "hedera:testnet", name: (id) => id, settlement: svc.settlement(job.id) });
    expect(view.settlement).toMatchObject({
      status: "settled",
      escrow: "0.0.7000",
      payouts: [{ seller: spec.name, paid: { display: "0.018 USDC" }, quality: 1 }],
      fee: [{ display: "0.002 USDC" }],
      link: "https://hashscan.io/testnet/transaction/0.0.11730923-1796480000-000000001",
    });
  });
});
