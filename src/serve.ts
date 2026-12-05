import { HTTPFacilitatorClient } from "@x402/core/server";
import type { Server } from "node:http";
import { apiApp } from "./api/server.js";
import { defaultFeed } from "./demo/prices.js";
import { demoSellers } from "./demo/sellers.js";
import { MirrorNode } from "./hedera/mirror.js";
import { Jury } from "./jury/jury.js";
import { jurySeller } from "./jury/service.js";
import { sellerApp } from "./market/seller.js";
import { DEMO_SELLERS, JURY_SELLER, scoreTrackRecords, type Runtime } from "./runtime.js";

const listen = (app: { listen(port: number, cb: () => void): Server }, port: number) =>
  new Promise<Server>((resolve) => {
    const s = app.listen(port, () => resolve(s));
  });

/** Start the three demo sellers, and the jury as a fourth x402 seller when it has jurors and an account. */
export async function startSellers(rt: Runtime, log: (line: string) => void = console.log): Promise<Server[]> {
  const cfg = rt.config;
  if (!cfg.sellerAccounts) throw new Error("no seller accounts yet: run `npm run setup` first");
  const facilitator = new HTTPFacilitatorClient({ url: cfg.facilitatorUrl });
  const specs = demoSellers({
    network: cfg.network,
    payTo: cfg.sellerAccounts,
    feed: defaultFeed(),
    mirror: MirrorNode.for(cfg.network),
    names: DEMO_SELLERS,
    simulateFrom: rt.evm,
    escrow: cfg.escrow?.accountId,
  });
  const ports = [cfg.sellerPorts.forecast, cfg.sellerPorts.volatility, cfg.sellerPorts.liquidity];
  const servers: Server[] = [];
  for (const [i, spec] of specs.entries()) {
    servers.push(await listen(sellerApp(spec, facilitator), ports[i]!));
    log(`  ${spec.name} on http://localhost:${ports[i]}  (paid to ${spec.payTo})`);
  }
  if (cfg.juryAccount && rt.seats.length > 0) {
    const spec = jurySeller({ jury: new Jury(rt.seats, rt.audit), network: cfg.network, payTo: cfg.juryAccount, name: JURY_SELLER, price: cfg.checkPrices.plan });
    servers.push(await listen(sellerApp(spec, facilitator), cfg.sellerPorts.jury));
    log(`  ${spec.name} on http://localhost:${cfg.sellerPorts.jury}  (paid to ${spec.payTo})`);
  }
  log(`  facilitator: ${cfg.facilitatorUrl}`);
  return servers;
}

/** Start the HTTP API and the loop that scores sellers' answers once their horizon passes. */
export async function startApi(rt: Runtime, log: (line: string) => void = console.log): Promise<{ server: Server; stop(): void }> {
  const server = await listen(apiApp(rt, { corsOrigin: process.env.CORS_ORIGIN }), rt.config.apiPort);
  log(`  API on http://localhost:${rt.config.apiPort}`);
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
