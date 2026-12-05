/**
 * Everything for the demo in one process: the seller agents, the jury seller
 * and the HTTP API (which also serves every seller under /sellers/<name>).
 *   npm start
 */
import { createRuntime } from "../src/runtime.js";
import { sellerSpecs, startApi, startSellers } from "../src/serve.js";
import type { SellerSpec } from "../src/market/seller.js";

const rt = await createRuntime();
console.log(`Etherate on ${rt.network}${rt.config.operator ? `, agent ${rt.config.operator.accountId}` : ""}`);
if (rt.directory.ens) console.log(`Seller directory: ENS ${rt.directory.ens.root} (Sepolia)`);
for (const w of rt.warnings) console.log(`! ${w}`);
let specs: SellerSpec[] = [];
console.log("\nSellers:");
try {
  specs = sellerSpecs(rt);
  await startSellers(rt, console.log, specs);
} catch (err) {
  console.log(`! sellers not started: ${(err as Error).message}`);
}
console.log("\nAPI:");
await startApi(rt, console.log, specs);
console.log("\nTry: curl -s localhost:" + rt.config.apiPort + "/config");
