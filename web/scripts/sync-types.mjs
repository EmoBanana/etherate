// Copies the backend's API contract into the frontend: npm run types:sync
import { readFile, writeFile } from "node:fs/promises";

const from = new URL("../../src/api/types.ts", import.meta.url);
const to = new URL("../src/api/types.ts", import.meta.url);
const header = "// Copied from src/api/types.ts by `npm run types:sync`. Change the backend's copy, then sync.\n\n";

await writeFile(to, header + (await readFile(from, "utf8")));
console.log("web/src/api/types.ts is in sync with src/api/types.ts");
