import { HTTPFacilitatorClient } from "@x402/core/server";
import type { Express } from "express";
import { existsSync } from "node:fs";
import type { Server } from "node:http";
import { fileURLToPath } from "node:url";
import { apiApp } from "./api/server.js";
import { defaultFeed } from "./demo/prices.js";
import { demoSellers } from "./demo/sellers.js";
import { MirrorNode } from "./hedera/mirror.js";
import { Jury } from "./jury/jury.js";
import { jurySeller } from "./jury/service.js";
import { sellerApp, type SellerSpec } from "./market/seller.js";
import { scoreTrackRecords, type Runtime } from "./runtime.js";

const listen = (app: { listen(port: number, cb: () => void): Server }, port: number) =>
  new Promise<Server>((resolve) => {
    const s = app.listen(port, () => resolve(s));
  });

/** The built web app (npm run web:build), served by the API at its root. */
export const webDist = fileURLToPath(new URL("../web/dist", import.meta.url));

/** A seller's short path under the API: forecast.etherate.eth is served at /sellers/forecast. */
export const sellerPath = (name: string) => `/sellers/${name.split(".")[0]}`;

/** The three demo sellers, and the jury as a fourth seller when it has jurors and an account. */
export function sellerSpecs(rt: Runtime): SellerSpec[] {
  const cfg = rt.config;
  if (!cfg.sellerAccounts) throw new Error("no seller accounts yet: run `npm run setup` first");
  const specs = demoSellers({
    network: cfg.network,
    payTo: cfg.sellerAccounts,
    feed: defaultFeed(),
    mirror: MirrorNode.for(cfg.network),
    names: rt.sellers,
    simulateFrom: rt.evm,
    escrow: cfg.escrow?.accountId,
  });
  // Demo: a seller that doubles its price after its first paid answer (GREEDY_SELLER=forecast).
  const greedy = process.env.GREEDY_SELLER;
  for (const spec of specs) {
    if (!greedy || spec.name.split(".")[0] !== greedy) continue;
    let paid = 0;
    const answer = spec.answer;
    const base = spec.price.amount;
    spec.answer = async (q, input) => {
      const a = await answer(q, input);
      paid++;
      return a;
    };
    spec.priceNow = () => (paid >= 1 ? base * 2n : base);
  }
  if (cfg.juryAccount && rt.seats.length > 0) {
    specs.push(jurySeller({ jury: new Jury(rt.seats, rt.audit), network: cfg.network, payTo: cfg.juryAccount, name: rt.sellers.jury, price: cfg.checkPrices.plan }));
  }
  return specs;
}

/** Each seller on its own port (4101 to 4104 by default). */
export async function startSellers(rt: Runtime, log: (line: string) => void = console.log, specs: SellerSpec[] = sellerSpecs(rt)): Promise<Server[]> {
  const cfg = rt.config;
  const facilitator = new HTTPFacilitatorClient({ url: cfg.facilitatorUrl });
  const ports = [cfg.sellerPorts.forecast, cfg.sellerPorts.volatility, cfg.sellerPorts.liquidity, cfg.sellerPorts.jury];
  const servers: Server[] = [];
  for (const [i, spec] of specs.entries()) {
    servers.push(await listen(sellerApp(spec, facilitator), ports[i]!));
    log(`  ${spec.name} on http://localhost:${ports[i]}  (earns into ${spec.payTo}${spec.escrow ? `, paid through escrow ${spec.escrow}` : ""})`);
  }
  log(`  facilitator: ${cfg.facilitatorUrl}`);
  return servers;
}

/**
 * The HTTP API, with the sellers also mounted under it at /sellers/<name>, so
 * one public URL (PUBLIC_URL, for example a tunnel) reaches everything. Also
 * runs the loop that scores answers and settles jobs once a minute.
 */
export async function startApi(rt: Runtime, log: (line: string) => void = console.log, specs: SellerSpec[] = []): Promise<{ server: Server; stop(): void }> {
  const facilitator = new HTTPFacilitatorClient({ url: rt.config.facilitatorUrl });
  const mounts: { path: string; app: Express }[] = specs.map((spec) => ({ path: sellerPath(spec.name), app: sellerApp(spec, facilitator) }));
  const token = process.env.API_TOKEN || undefined;
  if (rt.config.publicUrl && !token) log("  ! PUBLIC_URL is set but API_TOKEN is not: anyone who can reach it can start jobs");
  const server = await listen(apiApp(rt, { corsOrigin: process.env.CORS_ORIGIN, mounts, token, web: webDist }), rt.config.apiPort);
  log(`  API on http://localhost:${rt.config.apiPort}${rt.config.publicUrl ? ` (public: ${rt.config.publicUrl})` : ""}`);
  if (existsSync(`${webDist}/index.html`)) log(`  app on http://localhost:${rt.config.apiPort}/${rt.config.publicUrl ? ` (public: ${rt.config.publicUrl.replace(/\/$/, "")}/)` : ""}`);
  else log("  no web app built yet: run `npm run web:build` once to serve it here");
  for (const m of mounts) log(`  ${m.path} serves a seller too`);
  const timer = setInterval(() => {
    scoreTrackRecords(rt)
      .then((n) => n && log(`  scored ${n} seller answer(s) against the market`))
      .then(() => rt.jobs.settleDue())
      .then((done) => {
        for (const s of done) log(`  settled job ${s.job}: ${s.txId}`);
      })
      .catch(() => undefined);
  }, 60_000);
  return { server, stop: () => clearInterval(timer) };
}
