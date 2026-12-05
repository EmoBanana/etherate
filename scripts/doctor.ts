/**
 * Check everything a live run needs, and say what to fix.
 *   npm run doctor
 */
import { isAddress } from "viem";
import { openAiCompatible } from "../src/agent/models.js";
import { loadConfig } from "../src/config.js";
import { formatAmount, toUnits } from "../src/core/assets.js";
import { defaultFeed } from "../src/demo/prices.js";
import { MirrorNode } from "../src/hedera/mirror.js";
import { quoteExactInput } from "../src/hedera/saucerswap.js";
import { balanceOf, isAssociated } from "../src/hedera/wallet.js";
import { independenceWarnings, parseVote } from "../src/jury/jury.js";
import { SellerDirectory } from "../src/market/directory.js";

const cfg = loadConfig();
const mirror = MirrorNode.for(cfg.network);
let problems = 0;
const ok = (msg: string) => console.log(`✓ ${msg}`);
const bad = (msg: string, fix: string) => {
  problems++;
  console.log(`✗ ${msg}\n    ${fix}`);
};
const step = async (name: string, fn: () => Promise<void>) => {
  try {
    await fn();
  } catch (err) {
    bad(`${name}: ${err instanceof Error ? err.message : String(err)}`, "see the message above");
  }
};

console.log(`Etherate doctor (${cfg.network})\n`);

let evm: `0x${string}` | undefined;
await step("agent account", async () => {
  if (!cfg.operator) return bad("no agent account", "set HEDERA_ACCOUNT_ID and HEDERA_PRIVATE_KEY in .env");
  const id = cfg.operator.accountId;
  evm = await mirror.evmAddress(id);
  const hbar = await balanceOf(mirror, cfg.network, id, "HBAR");
  ok(`agent ${id} (${evm}) holds ${formatAmount("HBAR", hbar)}`);
  if (!(await isAssociated(mirror, cfg.network, id, "USDC"))) bad("USDC is not associated with the agent", "run npm run setup");
  else {
    const usdc = await balanceOf(mirror, cfg.network, id, "USDC");
    if (usdc < toUnits("USDC", "0.5")) bad(`agent holds only ${formatAmount("USDC", usdc)}; sellers are paid in USDC`, "get test USDC at https://faucet.circle.com (Hedera Testnet)");
    else ok(`agent holds ${formatAmount("USDC", usdc)}`);
  }
});

await step("setup", async () => {
  if (!cfg.topicId) bad("no audit topic", "run npm run setup");
  else ok(`audit topic ${cfg.topicId}`);
  if (!cfg.sellerAccounts) bad("no seller accounts", "run npm run setup");
  else ok(`seller accounts ${Object.values(cfg.sellerAccounts).join(", ")}`);
  if (!cfg.juryAccount) bad("no jury account (checks will be free and unpaid)", "run npm run setup");
});

await step("owner", async () => {
  if (!cfg.ownerAddress) bad("no OWNER_ADDRESS: the web app cannot sign", "set OWNER_ADDRESS to your MetaMask address in .env (the terminal flow works without it)");
  else if (!isAddress(cfg.ownerAddress)) bad(`OWNER_ADDRESS ${cfg.ownerAddress} is not an address`, "use the 0x address MetaMask shows");
  else ok(`owner ${cfg.ownerAddress} signs jobs`);
});

await step("price feed", async () => {
  const c = await defaultFeed().candles(5);
  ok(`HBAR $${c[c.length - 1]!.c} from exchange candles`);
});

await step("SaucerSwap", async () => {
  const q = await quoteExactInput(mirror, cfg.network, { sell: "HBAR", buy: "USDC", sellAmount: toUnits("HBAR", "10"), from: evm });
  ok(`SaucerSwap quotes 10 HBAR -> ${formatAmount("USDC", q.buyAmount)} (fee tier ${q.fee / 10_000}%)`);
});

await step("facilitator", async () => {
  const res = await fetch(`${cfg.facilitatorUrl.replace(/\/$/, "")}/supported`);
  const body = (await res.json()) as { kinds?: { network?: string; scheme?: string }[] };
  const kinds = body.kinds ?? [];
  if (kinds.some((k) => k.network === cfg.network)) ok(`x402 facilitator ${cfg.facilitatorUrl} supports ${cfg.network}`);
  else bad(`facilitator ${cfg.facilitatorUrl} does not list ${cfg.network}`, "set X402_FACILITATOR_URL to one that does, e.g. https://api.testnet.blocky402.com or https://x402.org/facilitator");
});

const ping = async (label: string, m: NonNullable<typeof cfg.planner>, json: boolean) => {
  const t0 = Date.now();
  const reply = await openAiCompatible({ ...m, timeoutMs: m.timeoutMs ?? 120_000 })(
    json
      ? [
          { role: "system", content: 'Reply with JSON only: {"verdict": "pass", "confidence": 1, "reason": "ready"}' },
          { role: "user", content: "Are you ready?" },
        ]
      : [{ role: "user", content: "Reply with the single word READY." }],
    { json, temperature: 0 },
  );
  if (json) parseVote(reply);
  ok(`${label} ${m.model} at ${m.baseUrl} answered in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
};

await step("planner", async () => {
  if (!cfg.planner) return bad("no planner", "set PLANNER_BASE_URL and PLANNER_MODEL (Ollama: http://localhost:11434/v1 and gemma4)");
  await ping("planner", cfg.planner, false);
  if (/:11434/.test(cfg.planner.baseUrl)) {
    console.log("    Ollama: the planner's prompt is 3,000 to 7,000 tokens. Give it room: set the context length to 16k or more in the Ollama app's settings, or run OLLAMA_CONTEXT_LENGTH=16384 ollama serve.");
  }
});
if (cfg.plannerFallback) await step("planner fallback", () => ping("planner fallback", cfg.plannerFallback!, false));

for (const [i, j] of cfg.jurors.entries()) await step(`juror ${i + 1}`, () => ping(`juror ${i + 1}`, j, true));
if (cfg.jurors.length === 0) bad("no jurors", "set JUROR_1_*, JUROR_2_*, JUROR_3_* (see .env.example)");
for (const w of independenceWarnings(cfg.planner, cfg.jurors)) bad(w, "pick jurors from other model families than the planner and each other");

await step("sellers", async () => {
  const d = new SellerDirectory(cfg.sellers);
  await d.refresh();
  const off = d.list().filter((e) => !e.online);
  if (off.length) bad(`sellers offline: ${off.map((e) => e.name).join(", ")}`, "start them with npm start (or npm run sellers)");
  else ok(`sellers online: ${d.list().map((e) => e.name).join(", ")}`);
});

console.log(problems ? `\n${problems} thing(s) to fix.` : "\nAll good.");
process.exit(problems ? 1 : 0);
