import express, { type Express, type NextFunction, type Request, type Response } from "express";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { toUnits } from "../core/assets.js";
import { hashscan } from "../hedera/ids.js";
import { TreasuryError, unconfiguredView, type PayoutKind } from "../blox/service.js";
import { JobError, type Job } from "../jobs/service.js";
import { amountView, jobView, sellerViews } from "../jobs/view.js";
import type { Runtime } from "../runtime.js";
import type { ConfigView, StatsView } from "./types.js";

const flag = (x: unknown, fallback: boolean) => (typeof x === "boolean" ? x : x === "true" ? true : x === "false" ? false : fallback);

/** The web app's own pages, which a browser may open directly. */
const PAGES = /^\/(jobs(\/[\w-]+)?|sellers|dashboard|status|treasury)?\/?$/;

/** A request made on this machine, not passed on by a tunnel or proxy. */
const isLocal = (req: Request) => {
  const ip = req.socket.remoteAddress ?? "";
  const forwarded = req.headers["x-forwarded-for"] ?? req.headers.forwarded ?? req.headers["x-real-ip"];
  return !forwarded && (ip === "127.0.0.1" || ip === "::1" || ip === "::ffff:127.0.0.1");
};

/**
 * The HTTP API the frontend builds against (see docs/API.md). With `web`, it
 * also serves the built app from that folder, so one URL is the whole demo.
 */
export function apiApp(rt: Runtime, opts: { corsOrigin?: string; mounts?: { path: string; app: Express }[]; token?: string; web?: string } = {}): Express {
  const app = express();
  const view = (job: Job) => jobView(job, { network: rt.network, name: rt.name, settlement: rt.jobs.settlement(job.id) });
  // With a token set, starting and cancelling jobs from elsewhere needs it (a plan check costs a fee
  // before anyone signs); the owner's own machine doesn't. Signing is protected by the owner's
  // signature itself; reads stay open.
  const guarded = (req: Request, res: Response, next: NextFunction) => {
    if (!opts.token || req.headers.authorization === `Bearer ${opts.token}` || isLocal(req)) return next();
    res.status(401).json({ error: "Starting or stopping jobs on this server needs its API token. Jobs, sellers and receipts are open to everyone." });
  };
  const web = opts.web && existsSync(join(opts.web, "index.html")) ? opts.web : undefined;

  app.use((req, res, next) => {
    res.setHeader("access-control-allow-origin", opts.corsOrigin ?? "*");
    res.setHeader("access-control-allow-methods", "GET, POST, OPTIONS");
    res.setHeader("access-control-allow-headers", "content-type, authorization, ngrok-skip-browser-warning");
    if (req.method === "OPTIONS") {
      res.status(204).end();
      return;
    }
    next();
  });
  // The app's pages share paths with the API (/jobs, /sellers): a browser opening one gets the app,
  // and the app's own requests (which don't ask for HTML) get JSON.
  if (web) {
    app.get(PAGES, (req, res, next) => {
      if (!req.headers.accept?.includes("text/html")) return next();
      res.setHeader("cache-control", "no-cache");
      res.sendFile(join(web, "index.html"));
    });
  }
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
      ...(rt.directory.ens ? { ens: { name: rt.directory.ens.root, records: rt.directory.ens.records, app: `https://sepolia.app.ens.domains/${rt.directory.ens.root}` } } : {}),
      jury: {
        seats: rt.seats.map((s) => ({ seat: s.id, family: s.family, model: s.model })),
        ...(paid ? { planCheckPrice: amountView("USDC", toUnits("USDC", c.checkPrices.plan)), workCheckPrice: amountView("USDC", toUnits("USDC", c.checkPrices.work)) } : {}),
        warnings: rt.warnings,
      },
    };
    res.json(body);
  });

  app.get("/stats", (_req, res) => {
    res.json(statsView(rt));
  });

  app.get("/sellers", async (_req, res) => {
    await rt.directory.refresh();
    res.json(sellerViews(rt.directory, rt.track));
  });

  app.get("/jobs", (_req, res) => {
    res.json(rt.jobs.list().map(view));
  });

  app.post("/jobs", guarded, (req, res) => {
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

  app.post("/jobs/:id/cancel", guarded, (req, res) => {
    res.json(view(rt.jobs.cancel(String(req.params.id))));
  });

  /** Etherate's treasury on Bloxchain: its rule, balance and payouts. */
  app.get("/treasury", async (_req, res) => {
    res.json(rt.treasury ? await rt.treasury.view() : unconfiguredView());
  });

  const treasury = () => {
    if (!rt.treasury) throw new TreasuryError(409, "The Bloxchain treasury isn't set up on this server: set BLOX_AGENT_KEY and BLOX_OWNER_KEY, then run npm run blox -- provision.");
    return rt.treasury;
  };

  /** A payout signed on the server: the agent's own attempt, or an owner payout when the server holds the owner's test key. */
  app.post("/treasury/payouts", guarded, async (req, res) => {
    const t = treasury();
    const payout = await t.payout(String((req.body ?? {}).kind ?? "") as PayoutKind);
    res.json({ payout, treasury: await t.view() });
  });

  /** An owner payout for the owner's wallet to sign (EIP-712). */
  app.post("/treasury/payouts/prepare", guarded, async (req, res) => {
    res.json(await treasury().prepare(String((req.body ?? {}).kind ?? "") as PayoutKind));
  });

  /** Send a prepared payout with the owner's signature; the account decides. */
  app.post("/treasury/payouts/:id/execute", guarded, async (req, res) => {
    const t = treasury();
    const payout = await t.execute(String(req.params.id), String((req.body ?? {}).signature ?? ""));
    res.json({ payout, treasury: await t.view() });
  });

  for (const m of opts.mounts ?? []) app.use(m.path, m.app);

  if (web) {
    // Hashed assets can be cached for good; the page itself is always checked again.
    app.use(
      express.static(web, {
        setHeaders: (res, path) => res.setHeader("cache-control", path.endsWith(".html") ? "no-cache" : "public, max-age=31536000, immutable"),
      }),
    );
  }

  app.use((_req, res) => {
    res.status(404).json({ error: "not found" });
  });

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof JobError || err instanceof TreasuryError) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    const status = (err as { status?: number; type?: string })?.type === "entity.parse.failed" ? 400 : 500;
    res.status(status).json({ error: err instanceof Error ? err.message : String(err) });
  });

  return app;
}

function statsView(rt: Runtime): StatsView {
  const jobs = rt.jobs.list();
  const sum = (into: Record<string, bigint>, m?: Record<string, bigint>) => {
    for (const [a, v] of Object.entries(m ?? {})) into[a] = (into[a] ?? 0n) + v;
  };
  const view = (m: Record<string, bigint>) =>
    Object.entries(m)
      .filter(([, v]) => v > 0n)
      .map(([a, v]) => amountView(a, v));
  const paid: Record<string, bigint> = {};
  const refunded: Record<string, bigint> = {};
  const marketFees: Record<string, bigint> = {};
  const juryFees: Record<string, bigint> = {};
  const settled = rt.jobs.settlements().filter((s) => s.status === "settled");
  for (const s of settled) {
    for (const p of s.plan?.payouts ?? []) sum(paid, { [p.asset]: p.amount });
    sum(refunded, s.plan?.refund);
    sum(marketFees, s.plan?.fee);
  }
  for (const j of jobs) for (const f of j.fees) if (f.txId) sum(juryFees, { [f.asset]: f.amount });
  return {
    jobs: jobs.length,
    completed: jobs.filter((j) => j.status === "completed").length,
    sellers: { paid: view(paid), refunded: view(refunded), settlements: settled.length },
    revenue: { marketFees: view(marketFees), juryFees: view(juryFees) },
  };
}
