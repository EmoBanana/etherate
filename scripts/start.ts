/**
 * Everything for the demo in one process: the seller agents, the jury seller
 * and the HTTP API.
 *   npm start
 */
import { createRuntime } from "../src/runtime.js";
import { startApi, startSellers } from "../src/serve.js";

const rt = await createRuntime();
console.log(`Etherate on ${rt.network}${rt.config.operator ? `, agent ${rt.config.operator.accountId}` : ""}`);
for (const w of rt.warnings) console.log(`! ${w}`);
console.log("\nSellers:");
try {
  await startSellers(rt);
} catch (err) {
  console.log(`! sellers not started: ${(err as Error).message}`);
}
console.log("\nAPI:");
await startApi(rt);
console.log("\nTry: curl -s localhost:" + rt.config.apiPort + "/config");
