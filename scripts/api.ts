/** Start the HTTP API only: npm run api */
import { createRuntime } from "../src/runtime.js";
import { startApi } from "../src/serve.js";

const rt = await createRuntime();
for (const w of rt.warnings) console.log(`! ${w}`);
await startApi(rt);
