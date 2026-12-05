import { describe, expect, it } from "vitest";
import { MemoryLog } from "../src/audit/log.js";
import { JobError } from "../src/jobs/service.js";
import { jobView } from "../src/jobs/view.js";
import { jobHarness, jurors } from "./helpers/jobs.js";

describe("a job from goal to receipt", () => {
  it("plans, checks, waits for one signature, then runs exactly what was signed", async () => {
    const { svc, owner, stranger, swaps } = jobHarness();
    const job = svc.create("Swap 100 HBAR into USDC now");
    expect(job.status).toBe("planning");

    const ready = await svc.waitFor(job.id, ["awaiting_signature", "failed"]);
    expect(ready.status).toBe("awaiting_signature");
    expect(ready.cardLines).toEqual([
      "Goal: Swap 100 HBAR into USDC now",
      "At most leaves: 100 HBAR",
      "At least arrives: 19 USDC",
      "Paid only to: SaucerSwap",
    ]);
    expect(ready.jury.plan?.summary).toBe("Jury: 3 of 3 say this matches your goal");
    const message = ready.signing!.message;
    expect(message).toContain("At most leaves: 100 HBAR");
    expect(message).toContain("Jury: 3 of 3 say this matches your goal");
    expect(message).toContain(`Job: ${job.id}`);
    expect(message).toContain(`Plan: ${ready.card!.planHash}`);
    expect(swaps).toHaveLength(0);

    const forged = await stranger.signMessage({ message });
    await expect(svc.sign(job.id, forged)).rejects.toMatchObject({ status: 401 });
    expect(job.status).toBe("awaiting_signature");

    await svc.sign(job.id, await owner.signMessage({ message }));
    expect(job.status).toBe("running");
    const done = await svc.waitFor(job.id, ["completed", "failed"]);
    expect(done.status).toBe("completed");
    expect(swaps).toHaveLength(1);
    expect(done.run?.steps).toMatchObject([{ status: "done", label: "swap" }]);
    expect(done.run?.arrived).toBe(true);
    expect(done.run?.benchmark).toMatchObject({ pair: "HBAR/USDC", trades: 1, sold: "100 HBAR" });

    await svc.flush(job.id);
    const types = (job.audit.messages ?? []).map((m) => m.type);
    for (const t of ["job.created", "plan.attempt", "plan.ready", "jury.commit", "jury.reveal", "jury.verdict", "card.ready", "job.signed", "step", "job.finished"]) {
      expect(types).toContain(t);
    }
    expect(types.indexOf("jury.reveal")).toBeGreaterThan(types.lastIndexOf("jury.commit"));

    const view = jobView(done, { network: "hedera:testnet", name: (id) => (id === "saucerswap" ? "SaucerSwap" : id) });
    expect(view.card?.maxOut).toEqual([{ asset: "HBAR", amount: "10000000000", display: "100 HBAR" }]);
    expect(view.card?.recipients).toEqual([{ id: "saucerswap", name: "SaucerSwap", caps: [{ asset: "HBAR", amount: "10000000000", display: "100 HBAR" }] }]);
    expect(view.jury.plan?.seats[0]).toMatchObject({ status: "voted", verdict: "pass", commit: expect.stringMatching(/^0x[0-9a-f]{64}$/) });
    expect(view.run?.trades[0]).toMatchObject({ sold: { display: "100 HBAR" }, link: "https://hashscan.io/testnet/transaction/0.0.11730923-1796479000-000000001" });
    expect(view.run?.result).toEqual({ price: 0.2, minimum: "19000000" });
    expect(() => JSON.stringify(view)).not.toThrow();
  });

  it("does not run without a fresh signature", async () => {
    const { svc, owner } = jobHarness({ signingTtlMs: -1 });
    const job = svc.create("Swap 100 HBAR into USDC now", { planCheck: false });
    const ready = await svc.waitFor(job.id, ["awaiting_signature", "failed"]);
    expect(ready.jury.plan).toBeUndefined();
    const sig = await owner.signMessage({ message: ready.signing!.message });
    await expect(svc.sign(job.id, sig)).rejects.toMatchObject({ status: 410 });
    await expect(svc.sign(job.id, "0x1234")).rejects.toBeInstanceOf(JobError);
  });

  it("can be cancelled before it runs", async () => {
    const { svc, swaps } = jobHarness();
    const job = svc.create("Swap 100 HBAR into USDC now");
    await svc.waitFor(job.id, ["awaiting_signature"]);
    svc.cancel(job.id);
    expect(job.status).toBe("cancelled");
    expect(() => svc.approve(job.id)).toThrow(/cancelled/);
    expect(swaps).toHaveLength(0);
  });

  it("shows the jury's dissent on the card", async () => {
    const seats = jurors();
    seats[1]!.chat = async () => JSON.stringify({ verdict: "fail", confidence: 0.8, reason: "It swaps more than the goal allows." });
    const { svc } = jobHarness({ seats });
    const job = svc.create("Swap 100 HBAR into USDC now");
    const ready = await svc.waitFor(job.id, ["awaiting_signature", "failed"]);
    expect(ready.jury.plan?.outcome).toBe("split");
    expect(ready.signing!.message).toContain("Jury: 2 of 3 say this matches your goal; 1 disagrees");
  });

  it("fails clearly when the planner cannot produce a plan", async () => {
    const { svc } = jobHarness({ planner: async () => "```js\nawait api.nothing.here({});\n```", maxAttempts: 2 });
    const job = svc.create("Do something impossible");
    const failed = await svc.waitFor(job.id, ["failed", "awaiting_signature"]);
    expect(failed.status).toBe("failed");
    expect(failed.error).toMatch(/no acceptable plan after 2 attempts/);
    expect(failed.attempts.map((a) => a.accepted)).toEqual([false, false]);
  });

  it("rejects empty goals and works without a planner configured", () => {
    const { svc } = jobHarness();
    expect(() => svc.create("  ")).toThrow(/goal is required/);
    const { svc: none } = jobHarness({ planner: undefined });
    expect(() => none.create("Swap")).toThrow(/no planner model/);
  });

  it("keeps the jury's sealed votes in the job's own trail", async () => {
    const logs: MemoryLog[] = [];
    const { svc } = jobHarness({
      audit: () => {
        const l = new MemoryLog();
        logs.push(l);
        return l;
      },
    });
    const job = svc.create("Swap 100 HBAR into USDC now");
    await svc.waitFor(job.id, ["awaiting_signature"]);
    await svc.flush(job.id);
    const entries = logs[0]!.entries;
    const commits = entries.filter((e) => e.type === "jury.commit");
    const reveals = entries.filter((e) => e.type === "jury.reveal");
    expect(commits).toHaveLength(3);
    expect(reveals).toHaveLength(3);
    expect(entries.find((e) => e.type === "plan.ready")?.body.code).toContain("api.dex.swap");
  });
});
