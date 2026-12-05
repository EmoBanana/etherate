import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import { createRuntime } from "../src/runtime.js";

describe("paper mode", () => {
  it("runs the whole flow with nothing moving and any wallet as the signer", async () => {
    process.env.PAPER_SPEED = "600";
    const cfg = { ...loadConfig({}), planner: undefined, plannerFallback: undefined, jurors: [], ownerAddress: undefined };
    const rt = await createRuntime(cfg, { paper: true });
    expect(rt.warnings[0]).toContain("paper mode");
    const job = rt.jobs.create("Move 20 HBAR into USDC over ten minutes");
    const ready = await rt.jobs.waitFor(job.id, ["awaiting_signature", "failed"]);
    expect(ready.status).toBe("awaiting_signature");
    expect(ready.jury.plan?.summary).toBe("Jury: 3 of 3 say this matches your goal");
    const wallet = privateKeyToAccount(generatePrivateKey());
    await rt.jobs.sign(job.id, await wallet.signMessage({ message: ready.signing!.message }));
    expect(job.signing?.owner).toBe(wallet.address);
    const done = await rt.jobs.waitFor(job.id, ["completed", "failed"]);
    expect(done.status).toBe("completed");
    expect(done.run!.steps.every((s) => s.detail === "paper: nothing moved")).toBe(true);
    expect(done.run!.trades).toHaveLength(2);
    expect(done.run!.purchases.map((p) => p.seller)).toEqual(["forecast.etherate.eth"]);
  }, 30_000);
});
