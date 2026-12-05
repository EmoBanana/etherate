/**
 * One-time Hedera setup for Etherate (testnet by default):
 *   npm run setup
 * - associates testnet USDC with your agent account
 * - creates the audit topic (only your key can write to it)
 * - creates accounts with USDC associated: three sellers and the jury (they
 *   receive fees), the escrow (holds seller fees until a job settles) and the
 *   treasury (Etherate's cut)
 * Ids go to .etherate/state.json; the new accounts' keys to .etherate/keys.json.
 * Both are git-ignored. Safe to run again: it only does what is missing.
 */
import { AccountCreateTransaction, Hbar, PrivateKey } from "@hiero-ledger/sdk";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { loadConfig, readState, STATE_DIR, writeState } from "../src/config.js";
import { formatAmount } from "../src/core/assets.js";
import { hederaClient } from "../src/hedera/client.js";
import { createTopic } from "../src/hedera/hcs.js";
import { hashscan } from "../src/hedera/ids.js";
import { MirrorNode } from "../src/hedera/mirror.js";
import { associate, balanceOf, isAssociated, tokenId } from "../src/hedera/wallet.js";

const cfg = loadConfig();
if (!cfg.operator) {
  console.error("Set HEDERA_ACCOUNT_ID and HEDERA_PRIVATE_KEY in .env first (a testnet account with an ECDSA key). See .env.example.");
  process.exit(1);
}
const network = cfg.network;
const { client, key, accountId } = hederaClient(network, cfg.operator);
const mirror = MirrorNode.for(network);
const state = readState();
if (state.network && state.network !== network) {
  console.error(`.etherate/state.json is for ${state.network}; move the .etherate folder aside to set up ${network}.`);
  process.exit(1);
}
state.network = network;
const usdc = tokenId(network, "USDC");
const keysPath = join(STATE_DIR, "keys.json");
const keys: Record<string, { accountId: string; privateKey: string }> = existsSync(keysPath) ? JSON.parse(readFileSync(keysPath, "utf8")) : {};
const saveKeys = () => {
  mkdirSync(STATE_DIR, { recursive: true });
  writeFileSync(keysPath, JSON.stringify(keys, null, 2) + "\n", { mode: 0o600 });
  chmodSync(keysPath, 0o600);
};

console.log(`Etherate setup on ${network}, agent account ${accountId}\n`);

const hbar = await balanceOf(mirror, network, accountId, "HBAR");
console.log(`- agent balance: ${formatAmount("HBAR", hbar)}`);
if (hbar < 20n * 10n ** 8n) console.log("  Low on HBAR. Top up at https://portal.hedera.com/faucet");

if (await isAssociated(mirror, network, accountId, "USDC")) {
  console.log(`- USDC (${usdc}) already associated`);
} else {
  const tx = await associate(client, accountId, [usdc]);
  console.log(`- associated USDC (${usdc}): ${hashscan(network, "transaction", tx)}`);
}
const usdcBalance = await balanceOf(mirror, network, accountId, "USDC").catch(() => 0n);
console.log(`- agent USDC: ${formatAmount("USDC", usdcBalance)}${usdcBalance < 1_000_000n ? "  (get test USDC at https://faucet.circle.com, network Hedera Testnet)" : ""}`);

if (cfg.topicId) {
  console.log(`- audit topic ${cfg.topicId}: ${hashscan(network, "topic", cfg.topicId)}`);
} else {
  state.topicId = await createTopic(client, "Etherate audit trail", key);
  writeState(state);
  console.log(`- created audit topic ${state.topicId}: ${hashscan(network, "topic", state.topicId)}`);
}

const roles = ["forecast", "volatility", "liquidity", "jury", "escrow", "treasury"] as const;
for (const role of roles) {
  const existing = role === "jury" || role === "escrow" || role === "treasury" ? state[role] : state.sellers?.[role];
  if (existing) {
    console.log(`- ${role} account ${existing}`);
    continue;
  }
  const k = PrivateKey.generateECDSA();
  const receipt = await (
    await new AccountCreateTransaction()
      .setECDSAKeyWithAlias(k)
      .setInitialBalance(new Hbar(1))
      .setMaxAutomaticTokenAssociations(10)
      .setAccountMemo(`etherate ${role}`)
      .execute(client)
  ).getReceipt(client);
  const id = receipt.accountId!.toString();
  keys[role] = { accountId: id, privateKey: k.toStringRaw() };
  saveKeys();
  await associate(client, id, [usdc], k);
  if (role === "jury" || role === "escrow" || role === "treasury") state[role] = id;
  else state.sellers = { ...(state.sellers ?? { forecast: "", volatility: "", liquidity: "" }), [role]: id };
  writeState(state);
  console.log(`- created ${role} account ${id} with USDC associated: ${hashscan(network, "account", id)}`);
}

client.close();
console.log(`
Done. State is in .etherate/state.json; the new accounts' keys are in .etherate/keys.json (keep it private).

Next:
  npm run doctor      check models, facilitator, pools and prices
  npm start           sellers, jury and the API on http://localhost:${cfg.apiPort}
  npm run job -- "Move 30 HBAR into USDC over the next 10 minutes. Consult the sellers first."`);
