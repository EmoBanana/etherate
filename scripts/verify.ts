/**
 * Check a job's receipts from the public Hedera record alone.
 *   npm run verify -- <job id> [--replay] [--topic 0.0.x]
 * Reads the audit topic from the mirror node, then checks the plan hash, the
 * sealed jury votes and their tally, the owner's signature and every
 * transaction. --replay rebuilds the dry runs from the logged snapshot and
 * compares the bounds with what was signed.
 */
import { readTopic, verifyJob } from "../src/audit/trail.js";
import { loadConfig } from "../src/config.js";
import { SandboxExecutor } from "../src/core/executor.js";
import { hashscan } from "../src/hedera/ids.js";
import { MirrorNode } from "../src/hedera/mirror.js";
import { createRuntime } from "../src/runtime.js";

const argv = process.argv.slice(2);
const job = argv.find((a) => !a.startsWith("--") && !/^\d+\.\d+\.\d+$/.test(a));
const topicArg = argv[argv.indexOf("--topic") + 1];
const cfg = loadConfig();
const topic = argv.includes("--topic") && topicArg ? topicArg : cfg.topicId;
if (!job || !topic) {
  console.error("Usage: npm run verify -- <job id> [--replay] [--topic 0.0.x]");
  process.exit(1);
}
const mirror = MirrorNode.for(cfg.network);
console.log(`Reading ${hashscan(cfg.network, "topic", topic)} …`);
const trail = await readTopic(mirror, topic);
const mine = trail.filter((m) => m.body.job === job);
for (const m of mine) {
  const label = m.body.label ?? m.body.summary ?? m.body.goal ?? m.body.error ?? "";
  console.log(`  #${m.seq} ${m.at} ${m.type}${label ? `  ${String(label)}` : ""}`);
}
const replay = argv.includes("--replay") ? { executor: new SandboxExecutor(), toolset: (await createRuntime(cfg)).tools() } : undefined;
const checks = await verifyJob(trail, job, { network: cfg.network, mirror, replay });
console.log("");
for (const c of checks) console.log(`${c.ok ? "✓" : "✗"} ${c.name}: ${c.detail}`);
process.exit(checks.every((c) => c.ok) ? 0 : 1);
