import express, { type Express, type NextFunction, type Request, type Response } from "express";
import { toUnits } from "../core/assets.js";
import { hashscan } from "../hedera/ids.js";
import { JobError, type Job } from "../jobs/service.js";
import { amountView, jobView, sellerViews } from "../jobs/view.js";
import type { Runtime } from "../runtime.js";
import type { ConfigView } from "./types.js";

const flag = (x: unknown, fallback: boolean) => (typeof x === "boolean" ? x : x === "true" ? true : x === "false" ? false : fallback);

/** The HTTP API the frontend builds against. See docs/API.md. */
export function apiApp(rt: Runtime, opts: { corsOrigin?: string } = {}): Express {
  const app = express();
  const view = (job: Job) => jobView(job, { network: rt.network, name: rt.name });

  app.use((req, res, next) => {
    res.setHeader("access-control-allow-origin", opts.corsOrigin ?? "*");
    res.setHeader("access-control-allow-methods", "GET, POST, OPTIONS");
    res.setHeader("access-control-allow-headers", "content-type");
    if (req.method === "OPTIONS") {
      res.status(204).end();
      return;
    }
    next();
  });
  app.use(express.json({ limit: "64kb" }));

  app.get("/health", (_req, res) => {
    res.json({ ok: true, network: rt.network, time: new Date().toISOString() });
  });

  app.get("/config", (_req, res) => {
    const c = rt.config;
    const net = rt.network.endsWith("mainnet") ? "mainnet" : "testnet";
    const paid = Boolean(c.juryAccount && c.operator);
    const body: ConfigView = {
      network: rt.network,
      owner: c.ownerAddress ?? "",
      ...(c.operator ? { agentAccount: c.operator.accountId } : {}),
      explorer: `https://hashscan.io/${net}`,
      ...(c.planner ? { planner: c.planner.model } : {}),
      ...(c.topicId ? { audit: { topicId: c.topicId, link: hashscan(rt.network, "topic", c.topicId) } } : {}),
      jury: {
        seats: rt.seats.map((s) => ({ seat: s.id, family: s.family, model: s.model })),
        ...(paid ? { planCheckPrice: amountView("USDC", toUnits("USDC", c.checkPrices.plan)), workCheckPrice: amountView("USDC", toUnits("USDC", c.checkPrices.work)) } : {}),
        warnings: rt.warnings,
      },
    };
    res.json(body);
  });

  app.get("/sellers", async (_req, res) => {
    await rt.directory.refresh();
    res.json(sellerViews(rt.directory, rt.track));
  });

  app.get("/jobs", (_req, res) => {
    res.json(rt.jobs.list().map(view));
  });

  app.post("/jobs", (req, res) => {
    const b = (req.body ?? {}) as Record<string, unknown>;
    const job = rt.jobs.create(b.goal, { planCheck: flag(b.planCheck, true), workCheck: flag(b.workCheck, false) });
    res.status(202).json(view(job));
  });

  app.get("/jobs/:id", (req, res) => {
    res.json(view(rt.jobs.get(String(req.params.id))));
  });

  /** Server-sent events: the full job view on every change. */
  app.get("/jobs/:id/events", (req, res) => {
    const job = rt.jobs.get(String(req.params.id));
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
    const send = (j: Job) => res.write(`data: ${JSON.stringify(view(j))}\n\n`);
    send(job);
    const off = rt.jobs.onUpdate((j) => {
      if (j.id === job.id) send(j);
    });
    const ping = setInterval(() => res.write(": ping\n\n"), 15_000);
    req.on("close", () => {
      off();
      clearInterval(ping);
    });
  });

  app.post("/jobs/:id/sign", async (req, res) => {
    const b = (req.body ?? {}) as Record<string, unknown>;
    const job = await rt.jobs.sign(String(req.params.id), b.signature);
    res.json(view(job));
  });

  app.post("/jobs/:id/cancel", (req, res) => {
    res.json(view(rt.jobs.cancel(String(req.params.id))));
  });

  app.use((_req, res) => {
    res.status(404).json({ error: "not found" });
  });

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof JobError) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    const status = (err as { status?: number; type?: string })?.type === "entity.parse.failed" ? 400 : 500;
    res.status(status).json({ error: err instanceof Error ? err.message : String(err) });
  });

  return app;
}
