/**
 * Score seller answers whose horizon has passed and settle every job that is
 * due: sellers paid by quality from escrow, in one transfer per job.
 *   npm run settle
 * (npm start does this every minute on its own.)
 */
import { formatAmount } from "../src/core/assets.js";
import { hashscan } from "../src/hedera/ids.js";
import { createRuntime, scoreTrackRecords } from "../src/runtime.js";

const rt = await createRuntime();
const scored = await scoreTrackRecords(rt);
console.log(`Scored ${scored} answer(s) against the market.`);
const waiting = rt.jobs.settlements().filter((s) => s.status === "waiting");
const done = await rt.jobs.settleDue();
for (const s of done) {
  console.log(`\nJob ${s.job} settled: ${hashscan(rt.network, "transaction", s.txId!)}`);
  for (const p of s.plan!.payouts) console.log(`  ${p.seller}: ${formatAmount(p.asset, p.amount)} (quality ${p.quality}: ${p.why})`);
  for (const [a, v] of Object.entries(s.plan!.fee)) if (v > 0n) console.log(`  Etherate: ${formatAmount(a, v)}`);
  for (const [a, v] of Object.entries(s.plan!.refund)) if (v > 0n) console.log(`  refunded to the agent: ${formatAmount(a, v)}`);
}
const still = waiting.filter((w) => !done.some((d) => d.job === w.job));
for (const s of still) console.log(`Job ${s.job} waits until ${new Date(s.settleAfter).toLocaleTimeString()}${s.error ? ` (${s.error})` : ""}.`);
if (!waiting.length) console.log("Nothing is waiting to settle.");
rt.close();
