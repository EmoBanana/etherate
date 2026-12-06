import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { apiApp } from "../src/api/server.js";
import type { ConfigView, JobView } from "../src/api/types.js";
import type { Runtime } from "../src/runtime.js";
import { jobHarness } from "./helpers/jobs.js";

const h = jobHarness();
const rt = {
  config: { network: "hedera:testnet", ownerAddress: h.owner.address, operator: { accountId: "0.0.11730923", privateKey: "unused" }, juryAccount: "0.0.5004", topicId: "0.0.5000", planner: { baseUrl: "http://localhost:11434/v1", model: "gemma4" }, checkPrices: { plan: "0.05", work: "0.02" }, apiPort: 0 },
  network: "hedera:testnet",
  seats: h.deps.seats,
  directory: h.deps.directory,
  track: h.deps.track,
  jobs: h.svc,
  name: h.deps.name,
  warnings: [],
} as unknown as Runtime;

let base = "";
let close = () => {};
const samples = process.env.WRITE_SAMPLES ? "docs/samples" : "";
const sample = (name: string, body: unknown) => {
  if (!samples) return;
  mkdirSync(samples, { recursive: true });
  writeFileSync(`${samples}/${name}.json`, JSON.stringify(body, null, 2) + "\n");
};

beforeAll(async () => {
  const server = apiApp(rt).listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  close = () => server.close();
});
afterAll(() => close());

const get = async (path: string) => {
  const res = await fetch(base + path);
  return { status: res.status, body: (await res.json()) as any };
};
const post = async (path: string, body: unknown) => {
  const res = await fetch(base + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  return { status: res.status, body: (await res.json()) as any };
};
const until = async (id: string, statuses: string[]) => {
  for (let i = 0; i < 200; i++) {
    const { body } = await get(`/jobs/${id}`);
    if (statuses.includes(body.status)) return body as JobView;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error("timed out");
};

describe("HTTP API", () => {
  it("serves config and health", async () => {
    const health = await get("/health");
    expect(health.body).toMatchObject({ ok: true, network: "hedera:testnet" });
    const config = (await get("/config")).body as ConfigView;
    expect(config).toMatchObject({
      network: "hedera:testnet",
      owner: h.owner.address,
      agentAccount: "0.0.11730923",
      explorer: "https://hashscan.io/testnet",
      planner: "gemma4",
      audit: { topicId: "0.0.5000", link: "https://hashscan.io/testnet/topic/0.0.5000" },
      jury: { planCheckPrice: { display: "0.05 USDC" }, workCheckPrice: { display: "0.02 USDC" } },
    });
    expect(config.jury.seats).toHaveLength(3);
    sample("config", config);
  });

  it("takes a goal to a signed, finished job", async () => {
    const created = await post("/jobs", { goal: "Swap 100 HBAR into USDC now", planCheck: true });
    expect(created.status).toBe(202);
    expect(created.body).toMatchObject({ status: "planning", options: { planCheck: true, workCheck: false } });
    sample("job-planning", created.body);
    const id = created.body.id as string;

    const ready = await until(id, ["awaiting_signature", "failed"]);
    expect(ready.status).toBe("awaiting_signature");
    expect(ready.card?.lines[1]).toBe("At most leaves: 100 HBAR");
    expect(ready.jury.plan?.summary).toBe("Jury: 3 of 3 say this matches your goal");
    sample("job-awaiting-signature", ready);

    const wrong = await post(`/jobs/${id}/sign`, { signature: await h.stranger.signMessage({ message: ready.signing!.message }) });
    expect(wrong).toMatchObject({ status: 401, body: { error: expect.stringContaining("not the owner's signature") } });
    sample("error-401", wrong.body);

    const signed = await post(`/jobs/${id}/sign`, { signature: await h.owner.signMessage({ message: ready.signing!.message }) });
    expect(signed.status).toBe(200);
    expect(signed.body.status).toBe("running");
    sample("job-running", signed.body);

    const done = await until(id, ["completed", "failed"]);
    expect(done.status).toBe("completed");
    expect(done.run?.steps[0]).toMatchObject({ status: "done" });
    expect(done.signing?.by).toBe("owner");
    sample("job-completed", done);

    const again = await post(`/jobs/${id}/sign`, { signature: "0x" + "1".repeat(130) });
    expect(again.status).toBe(409);
    const list = await get("/jobs");
    expect(list.body.map((j: JobView) => j.id)).toContain(id);
  });

  it("streams job updates as server-sent events", async () => {
    const created = await post("/jobs", { goal: "Swap 100 HBAR into USDC now" });
    const res = await fetch(`${base}/jobs/${created.body.id}/events`);
    expect(res.headers.get("content-type")).toContain("text/event-stream");
    const reader = res.body!.getReader();
    const seen = new Set<string>();
    let text = "";
    while (!seen.has("awaiting_signature")) {
      const { value, done } = await reader.read();
      if (done) break;
      text += new TextDecoder().decode(value);
      for (const m of text.matchAll(/^data: (.*)$/gm)) seen.add((JSON.parse(m[1]!) as JobView).status);
    }
    await reader.cancel();
    expect(seen.has("planning")).toBe(true);
    expect(seen.has("awaiting_signature")).toBe(true);
    const cancelled = await post(`/jobs/${created.body.id}/cancel`, {});
    expect(cancelled.body.status).toBe("cancelled");
    sample("job-cancelled", cancelled.body);
  });

  it("answers errors as JSON", async () => {
    expect(await get("/jobs/nope")).toMatchObject({ status: 404, body: { error: "no job nope" } });
    expect(await post("/jobs", {})).toMatchObject({ status: 400, body: { error: "goal is required" } });
    const bad = await fetch(base + "/jobs", { method: "POST", headers: { "content-type": "application/json" }, body: "{" });
    expect(bad.status).toBe(400);
    const pre = await fetch(base + "/jobs", { method: "OPTIONS" });
    expect(pre.status).toBe(204);
    expect(pre.headers.get("access-control-allow-origin")).toBe("*");
  });
});

describe("HTTP API with a token", () => {
  it("needs the token to start or cancel a job through a tunnel, but not to read or sign", async () => {
    const h2 = jobHarness();
    const rt2 = { ...rt, jobs: h2.svc } as unknown as Runtime;
    const server = apiApp(rt2, { token: "s3cret" }).listen(0);
    await new Promise((r) => server.once("listening", r));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const tunnel = { "content-type": "application/json", "x-forwarded-for": "203.0.113.7" };
    try {
      const denied = await fetch(`${url}/jobs`, { method: "POST", headers: tunnel, body: JSON.stringify({ goal: "Swap 100 HBAR into USDC now" }) });
      expect(denied.status).toBe(401);
      expect(((await denied.json()) as { error: string }).error).toContain("API token");
      const ok = await fetch(`${url}/jobs`, { method: "POST", headers: { ...tunnel, authorization: "Bearer s3cret" }, body: JSON.stringify({ goal: "Swap 100 HBAR into USDC now" }) });
      expect(ok.status).toBe(202);
      const id = ((await ok.json()) as JobView).id;
      expect((await fetch(`${url}/jobs/${id}`, { headers: tunnel })).status).toBe(200);
      expect((await fetch(`${url}/jobs/${id}/cancel`, { method: "POST", headers: tunnel })).status).toBe(401);
      // The owner's own machine doesn't need it.
      const local = await fetch(`${url}/jobs`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ goal: "Swap 100 HBAR into USDC now" }) });
      expect(local.status).toBe(202);
    } finally {
      server.close();
    }
  });
});

describe("HTTP API with the web app", () => {
  it("serves the built app next to the API, sending its pages to browsers and JSON to the app", async () => {
    const dir = mkdtempSync(join(tmpdir(), "etherate-web-"));
    writeFileSync(join(dir, "index.html"), "<!doctype html><title>Etherate</title>");
    mkdirSync(join(dir, "assets"));
    writeFileSync(join(dir, "assets", "app-1a2b.js"), "console.log(1)");
    const server = apiApp(rt, { web: dir }).listen(0);
    await new Promise((r) => server.once("listening", r));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const browser = { accept: "text/html,application/xhtml+xml,*/*;q=0.8" };
    try {
      const page = await fetch(`${url}/`, { headers: browser });
      expect(page.status).toBe(200);
      expect(await page.text()).toContain("<title>Etherate</title>");
      expect(page.headers.get("cache-control")).toBe("no-cache");
      for (const path of ["/jobs", "/jobs/abc123", "/sellers", "/dashboard", "/status"]) {
        expect(await (await fetch(url + path, { headers: browser })).text()).toContain("<title>Etherate</title>");
      }
      expect(Array.isArray(await (await fetch(`${url}/jobs`)).json())).toBe(true);
      expect(((await (await fetch(`${url}/config`, { headers: browser })).json()) as ConfigView).network).toBe("hedera:testnet");
      const asset = await fetch(`${url}/assets/app-1a2b.js`);
      expect(asset.headers.get("cache-control")).toContain("immutable");
      expect((await fetch(`${url}/nope`)).status).toBe(404);
      const pre = await fetch(`${url}/jobs`, { method: "OPTIONS" });
      expect(pre.headers.get("access-control-allow-headers")).toContain("ngrok-skip-browser-warning");
    } finally {
      server.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
