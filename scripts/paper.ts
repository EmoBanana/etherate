/**
 * The whole flow with nothing moving: for building the frontend, or trying
 * goals before spending testnet funds.
 *   npm run paper
 * No keys needed. Uses PLANNER_* and JUROR_* when set, canned ones otherwise.
 * Any wallet may sign (MetaMask works). PAPER_SPEED (default 30) speeds up time.
 */
import { loadConfig } from "../src/config.js";
import { createRuntime } from "../src/runtime.js";
import { startApi } from "../src/serve.js";

const rt = await createRuntime(loadConfig(), { paper: true });
console.log("Etherate in paper mode");
for (const w of rt.warnings) console.log(`! ${w}`);
await startApi(rt);
console.log(`\nTry: curl -s -X POST localhost:${rt.config.apiPort}/jobs -H 'content-type: application/json' -d '{"goal":"Move 20 HBAR into USDC over ten minutes"}'`);
