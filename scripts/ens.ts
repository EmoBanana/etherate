/**
 * Publish the market in ENS on Sepolia, so agents find sellers by name.
 *   npm run ens                      what each name should say, and what it says now
 *   npm run ens -- --write           set the records that differ
 *   npm run ens -- --write --track   also publish each measurable seller's track record
 *
 * Before --write: in the ENS app (https://sepolia.app.ens.domains) register
 * ENS_DIRECTORY (for example etherate.eth) and create its subnames forecast,
 * volatility, liquidity and jury. --write needs ENS_OWNER_KEY, the private key
 * of the Sepolia account that owns them (testnet only), and Sepolia ETH for gas.
 * Without a key, set the printed records by hand in the ENS app.
 */
import { loadConfig } from "../src/config.js";
import { formatAmount } from "../src/core/assets.js";
import { KEYS, viemEnsReader, writeEnsRecords } from "../src/market/ens.js";
import { manifestOf } from "../src/market/seller.js";
import { createRuntime } from "../src/runtime.js";
import { sellerPath, sellerSpecs } from "../src/serve.js";

const argv = process.argv.slice(2);
const cfg = loadConfig();
if (!cfg.ensDirectory) {
  console.error("Set ENS_DIRECTORY in .env to your Sepolia ENS name, for example etherate.eth.");
  process.exit(1);
}
const root = cfg.ensDirectory;
const rt = await createRuntime(cfg);
const specs = sellerSpecs(rt);
const ports = [cfg.sellerPorts.forecast, cfg.sellerPorts.volatility, cfg.sellerPorts.liquidity, cfg.sellerPorts.jury];
const urlOf = (name: string, i: number) => (cfg.publicUrl ? `${cfg.publicUrl}${sellerPath(name)}` : `http://localhost:${ports[i]}`);

const wanted = new Map<string, Record<string, string>>();
wanted.set(root, {
  [KEYS.sellers]: specs.map((s) => s.name).join(","),
  [KEYS.description]: "Etherate: your agent iterates, you sign once. The names below are x402 seller agents on Hedera; receipts are on the HCS topic.",
  ...(cfg.topicId ? { [KEYS.topic]: cfg.topicId } : {}),
  ...(cfg.operator ? { [KEYS.hedera]: cfg.operator.accountId } : {}),
  ...(cfg.publicUrl ? { [KEYS.url]: cfg.publicUrl } : {}),
});
specs.forEach((spec, i) => {
  const m = manifestOf(spec);
  const records: Record<string, string> = {
    [KEYS.url]: urlOf(spec.name, i),
    [KEYS.description]: spec.service,
    [KEYS.payTo]: m.price.payTo,
    [KEYS.hedera]: spec.payTo,
    [KEYS.network]: spec.network,
    [KEYS.price]: formatAmount(spec.price.asset, spec.price.amount),
  };
  if (argv.includes("--track") && spec.measurable) {
    const t = rt.track.summary(spec.name);
    records[KEYS.track] = t.score === null ? `no scored answers yet (${t.answers} answers)` : `${t.score} mean score over ${t.scored} scored answers`;
  }
  wanted.set(spec.name, records);
});

const reader = viemEnsReader(cfg.ensRpcUrl);
const diffs = new Map<string, Record<string, string>>();
for (const [name, records] of wanted) {
  console.log(`\n${name}  https://sepolia.app.ens.domains/${name}`);
  const diff: Record<string, string> = {};
  for (const [k, v] of Object.entries(records)) {
    const now = await reader.text(name, k);
    const same = now === v;
    if (!same) diff[k] = v;
    console.log(`  ${same ? "✓" : "✗"} ${k} = ${v}${same ? "" : `   (now: ${now ?? "unset"})`}`);
  }
  if (Object.keys(diff).length) diffs.set(name, diff);
}
if (!cfg.publicUrl) console.log("\nNote: without PUBLIC_URL the url records point at localhost, which only this machine can reach.");
if (diffs.size === 0) {
  console.log("\nENS already says everything it should.");
  process.exit(0);
}
if (!argv.includes("--write")) {
  console.log(`\n${diffs.size} name(s) need records. Set them in the ENS app, or run npm run ens -- --write with ENS_OWNER_KEY set.`);
  process.exit(0);
}
// MetaMask shows private keys without the 0x; take either.
const raw = (process.env.ENS_OWNER_KEY ?? "").trim();
if (!raw) {
  console.error("\nENS_OWNER_KEY is empty: set it in .env to the private key of the Sepolia account that owns these names (testnet only).");
  process.exit(1);
}
if (!/^(0x)?[0-9a-fA-F]{64}$/.test(raw)) {
  console.error(`\nENS_OWNER_KEY doesn't look like a private key: expected 64 hex characters (with or without 0x), got ${raw.length} characters.`);
  process.exit(1);
}
const key = raw.startsWith("0x") ? raw : `0x${raw}`;
for (const [name, records] of diffs) {
  try {
    const r = await writeEnsRecords({ rpcUrl: cfg.ensRpcUrl, ownerKey: key as `0x${string}`, name, records });
    console.log(`✓ ${name}: ${Object.keys(records).length} record(s) via ${r.version} resolver ${r.resolver}  https://sepolia.etherscan.io/tx/${r.txHash}`);
  } catch (err) {
    console.log(`✗ ${name}: ${err instanceof Error ? err.message : String(err)}`);
  }
}
