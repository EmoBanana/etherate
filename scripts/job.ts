/**
 * Run one job in the terminal: plan, dry runs, jury, sign once, live run.
 *   npm run job -- "Move 30 HBAR into USDC over the next 10 minutes. Consult the sellers first."
 * Flags: --no-plan-check  --work-check  --yes (approve without asking; for unattended demos)
 * Sellers must be running (npm start, or npm run sellers) for plans that buy answers.
 */
import { createInterface } from "node:readline/promises";
import { duration } from "../src/core/card.js";
import { createRuntime, scoreTrackRecords } from "../src/runtime.js";
import type { Job } from "../src/jobs/service.js";

const argv = process.argv.slice(2);
const goal = argv.filter((a) => !a.startsWith("--")).join(" ").trim();
if (!goal) {
  console.error('Usage: npm run job -- "your goal" [--no-plan-check] [--work-check] [--yes]');
  process.exit(1);
}
const rt = await createRuntime();
for (const w of rt.warnings) console.log(`! ${w}`);

const job = rt.jobs.create(goal, { planCheck: !argv.includes("--no-plan-check"), workCheck: argv.includes("--work-check") });
console.log(`\nJob ${job.id}: ${job.goal}`);
if (job.audit.link) console.log(`Audit trail: ${job.audit.link}`);

let lastStatus = "";
let attempts = 0;
let steps = 0;
rt.jobs.onUpdate((j: Job) => {
  if (j.id !== job.id) return;
  while (attempts < j.attempts.length) {
    const a = j.attempts[attempts++]!;
    console.log(a.accepted ? `  draft ${a.n}: accepted` : `  draft ${a.n}: rejected (${a.reason})`);
  }
  if (j.status !== lastStatus) {
    lastStatus = j.status;
    console.log(`\n[${j.status}]`);
  }
  const s = j.run?.steps ?? [];
  while (steps < s.length) {
    const st = s[steps++]!;
    console.log(`  ${st.status === "done" ? "✓" : st.status === "refused" ? "⛔" : "✗"} ${st.label}${st.detail ? ` (${st.detail})` : ""}${st.link ? `\n    ${st.link}` : ""}`);
  }
});

const ready = await rt.jobs.waitFor(job.id, ["awaiting_signature", "failed", "cancelled"]);
if (ready.status !== "awaiting_signature") {
  console.log(`\nThe job ${ready.status}: ${ready.error ?? ""}`);
  await rt.jobs.flush(job.id);
  rt.close();
  process.exit(1);
}

console.log("\n──────── what you are signing ────────");
for (const line of ready.cardLines ?? []) console.log(line);
if (ready.jury.plan) {
  console.log(ready.jury.plan.summary);
  for (const s of ready.jury.plan.seats) {
    console.log(`  ${s.seat} ${s.model}: ${s.status === "voted" ? `${s.vote!.verdict} (${s.vote!.confidence}) ${s.vote!.reason}` : `unavailable: ${s.error}`}`);
  }
}
console.log(`Dry-run worlds: ${ready.card!.scenarios.join(", ")}`);
if (ready.card!.maxDurationMs) console.log(`Stopped if still running after about ${duration(ready.card!.maxDurationMs * 1.2 + 5 * 60_000)}`);
console.log("──────────────────────────────────────");
if (argv.includes("--show-code")) console.log(`\n${ready.code}\n`);

let yes = argv.includes("--yes");
if (!yes) {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const answer = await rl.question("\nSign once and run it? Type 'code' to read the program first. [y/N/code] ");
  if (answer.trim().toLowerCase() === "code") {
    console.log(`\n${ready.code}\n`);
    yes = (await rl.question("Sign once and run it? [y/N] ")).trim().toLowerCase().startsWith("y");
  } else {
    yes = answer.trim().toLowerCase().startsWith("y");
  }
  rl.close();
}
if (!yes) {
  rt.jobs.cancel(job.id);
  await rt.jobs.flush(job.id);
  console.log("Not signed. Nothing ran.");
  rt.close();
  process.exit(0);
}

process.on("SIGINT", () => {
  console.log("\nStopping before the next step…");
  try {
    rt.jobs.cancel(job.id);
  } catch {
    /* already finished */
  }
});
rt.jobs.approve(job.id);
const done = await rt.jobs.waitFor(job.id, ["completed", "failed", "cancelled"]);

console.log(`\nResult: ${done.status}${done.error ? ` (${done.error})` : ""}`);
if (done.run) {
  if (done.run.result !== undefined) console.log(`Plan returned: ${JSON.stringify(done.run.result, (_k, v) => (typeof v === "bigint" ? v.toString() : v))}`);
  console.log(`Signed minimums arrived: ${done.run.arrived ? "yes" : "no"}`);
  for (const l of done.run.logs) console.log(`  log: ${l}`);
  const b = done.run.benchmark;
  if (b) console.log(`Against plain DCA over the same window: agent sold at $${b.agentPrice}, DCA $${b.dcaPrice} (${b.edgeBps >= 0 ? "+" : ""}${b.edgeBps} bps)`);
}
for (const v of done.jury.work) console.log(`Work check: ${v.summary}`);
const settlement = rt.jobs.settlement(job.id);
if (settlement?.status === "waiting") {
  console.log(`Seller fees are in escrow until ${new Date(settlement.settleAfter).toLocaleTimeString()}, when every answer can be judged.`);
  console.log("Sellers are then paid by quality in one transfer. Keep `npm start` running, or run `npm run settle` after that time.");
}
for (const f of done.fees) console.log(`Jury fee (${f.kind} check): ${f.error ? `not paid: ${f.error}` : f.link}`);
console.log("\nWriting the audit trail…");
await rt.jobs.flush(job.id);
await scoreTrackRecords(rt).catch(() => 0);
if (done.audit.link) console.log(`Audit trail: ${done.audit.link} (${done.audit.messages.length} messages)`);
rt.close();
process.exit(done.status === "completed" ? 0 : 1);
