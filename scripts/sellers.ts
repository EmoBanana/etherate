/**
 * Start the three demo seller agents as x402 services.
 *   npm run sellers
 * Needs the seller accounts from `npm run setup`.
 */
import { HTTPFacilitatorClient } from "@x402/core/server";
import { loadConfig } from "../src/config.js";
import { defaultFeed } from "../src/demo/prices.js";
import { demoSellers } from "../src/demo/sellers.js";
import { MirrorNode } from "../src/hedera/mirror.js";
import { sellerApp } from "../src/market/seller.js";

const cfg = loadConfig();
if (!cfg.sellerAccounts) {
  console.error("No seller accounts yet. Run `npm run setup` first.");
  process.exit(1);
}
const facilitator = new HTTPFacilitatorClient({ url: cfg.facilitatorUrl });
const specs = demoSellers({ network: cfg.network, payTo: cfg.sellerAccounts, feed: defaultFeed(), mirror: MirrorNode.for(cfg.network) });
const ports = [4101, 4102, 4103];
specs.forEach((spec, i) => {
  const port = Number(process.env[`SELLER_${i + 1}_PORT`] || ports[i]);
  sellerApp(spec, facilitator).listen(port, () => {
    console.log(`${spec.name} on http://localhost:${port}  pays to ${spec.payTo}`);
  });
});
console.log(`Facilitator: ${cfg.facilitatorUrl}`);
