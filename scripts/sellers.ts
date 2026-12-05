/** Start the demo seller agents (and the jury seller) as x402 services: npm run sellers */
import { createRuntime } from "../src/runtime.js";
import { startSellers } from "../src/serve.js";

const rt = await createRuntime();
console.log("Sellers:");
await startSellers(rt);
