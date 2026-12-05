import { describe, expect, it } from "vitest";
import { MemoryLog, type AuditEntry } from "../src/audit/log.js";
import { readTopic, verifyJob, type TrailMessage } from "../src/audit/trail.js";
import { encode } from "../src/core/codec.js";
import { SandboxExecutor } from "../src/core/executor.js";
import { MirrorNode } from "../src/hedera/mirror.js";
import { jobHarness } from "./helpers/jobs.js";
import { testToolset } from "./helpers/tools.js";

/** One topic shared by all jobs, like HCS: every message carries its job id. */
class Topic {
  readonly texts: string[] = [];
  log(job: string): MemoryLog {
    const topic = this;
    return new (class extends MemoryLog {
      override async append(type: string, body: Record<string, unknown>): Promise<AuditEntry> {
        topic.texts.push(encode({ v: 1, type, at: new Date().toISOString(), job, ...body }));
        return super.append(type, body);
      }
    })();
  }
  /** A mirror node serving the topic, splitting long messages into 1 KB chunks as HCS does. */
  mirror(results: Record<string, string> = {}): MirrorNode {
    const messages: unknown[] = [];
    let seq = 0;
    this.texts.forEach((text, i) => {
      const bytes = Buffer.from(text, "utf8");
      const total = Math.ceil(bytes.length / 1024);
      for (let n = 0; n < total; n++) {
        seq++;
        messages.push({
          consensus_timestamp: `${1796480000 + seq}.000000000`,
          sequence_number: seq,
          message: bytes.subarray(n * 1024, (n + 1) * 1024).toString("base64"),
          chunk_info: total > 1 ? { initial_transaction_id: { account_id: "0.0.1", transaction_valid_start: `${i}.0`, nonce: 0 }, number: n + 1, total } : null,
        });
      }
    });
    const f = (async (url: string) => {
      const path = new URL(url).pathname;
      if (path.startsWith("/api/v1/topics/")) {
        const page = new URL(url).searchParams.get("page") ?? "0";
        const p = Number(page);
        const slice = messages.slice(p * 100, (p + 1) * 100);
        const next = (p + 1) * 100 < messages.length ? `/api/v1/topics/0.0.5000/messages?limit=100&order=asc&page=${p + 1}` : null;
        return new Response(JSON.stringify({ messages: slice, links: { next } }));
      }
      if (path.startsWith("/api/v1/transactions/")) {
        const id = path.split("/").pop()!;
        return new Response(JSON.stringify({ transactions: [{ result: results[id] ?? "SUCCESS" }] }));
      }
      return new Response("{}", { status: 404 });
    }) as typeof fetch;
    return new MirrorNode("http://mirror.test", f);
  }
}

async function signedJob() {
  const topic = new Topic();
  const h = jobHarness({ audit: (id) => topic.log(id) });
  const job = h.svc.create("Swap 100 HBAR into USDC now");
  const ready = await h.svc.waitFor(job.id, ["awaiting_signature"]);
  await h.svc.sign(job.id, await h.owner.signMessage({ message: ready.signing!.message }));
  await h.svc.waitFor(job.id, ["completed", "failed"]);
  await h.svc.flush(job.id);
  return { topic, job, h };
}

describe("verifying a job from its public trail", () => {
  it("checks the plan hash, sealed votes, tally, signature and transactions, and replays the dry runs", async () => {
    const { topic, job } = await signedJob();
    const mirror = topic.mirror();
    const trail = await readTopic(mirror, "0.0.5000");
    expect(trail.find((m) => m.type === "snapshot")).toBeTruthy();
    expect(topic.texts.some((t) => t.length > 1024)).toBe(true);
    const checks = await verifyJob(trail, job.id, { mirror, replay: { executor: new SandboxExecutor(), toolset: testToolset() } });
    const by = Object.fromEntries(checks.map((c) => [c.name, c]));
    expect(checks.filter((c) => !c.ok)).toEqual([]);
    expect(by["plan hash"]!.ok).toBe(true);
    expect(by["plan check votes"]!.detail).toContain("every reveal matches its sealed commit");
    expect(by["plan check tally"]!.detail).toBe("recounted pass; logged pass");
    expect(by["owner signature"]!.detail).toContain("signed by 0x");
    expect(by["transactions"]!.detail).toBe("1 transaction(s) succeeded on Hedera");
    expect(by["replay"]!.detail).toContain("the bounds match the signed card");
  });

  it("catches a changed program, a changed vote and a failed transaction", async () => {
    const { topic, job } = await signedJob();
    const trail = await readTopic(topic.mirror({ "0.0.11730923-1796479000-000000001": "CONTRACT_REVERT_EXECUTED" }), "0.0.5000");
    const tamper = (t: TrailMessage[], type: string, patch: (b: Record<string, unknown>) => void) =>
      t.map((m) => {
        if (m.type !== type) return m;
        const body = structuredClone(m.body);
        patch(body);
        return { ...m, body };
      });
    let t = tamper(trail, "plan.ready", (b) => {
      b.code = String(b.code).replace("0.95", "0.5");
    });
    let checks = await verifyJob(t, job.id);
    expect(checks.find((c) => c.name === "plan hash")!.ok).toBe(false);

    let first = true;
    t = tamper(trail, "jury.reveal", (b) => {
      if (!first) return;
      first = false;
      (b.vote as { verdict: string }).verdict = "fail";
    });
    checks = await verifyJob(t, job.id);
    expect(checks.find((c) => c.name === "plan check votes")!.ok).toBe(false);

    checks = await verifyJob(trail, job.id, { mirror: topic.mirror({ "0.0.11730923-1796479000-000000001": "CONTRACT_REVERT_EXECUTED" }) });
    expect(checks.find((c) => c.name === "transactions")).toMatchObject({ ok: false, detail: "swap: CONTRACT_REVERT_EXECUTED" });
  });

  it("says when a job is not on the trail", async () => {
    expect(await verifyJob([], "nope")).toEqual([{ name: "trail", ok: false, detail: "no messages for job nope" }]);
  });
});
