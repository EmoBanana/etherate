/**
 * Etherate's treasury as a Bloxchain governed account (BasicAccount, @bloxchain/sdk 2.0.x).
 *   npm run blox -- provision   mint the account if needed, whitelist the token, grant the two roles
 *   npm run blox -- demo        one allowed payout and two refused ones, each logged to the HCS trail
 *   npm run blox -- status      account, roles, whitelist and balance
 *
 * Policy: payouts are transfer(address,uint256) on one token (BLOX_TOKEN). The owner
 * signs each payout; the agent executes it. The agent alone cannot pay, and no other
 * token or contract can be called. Base Sepolia by default; testnet keys only.
 */
import { erc20Abi, formatUnits, isAddress, type Address, type Hex } from "viem";
import { loadConfig, readState, writeState } from "../src/config.js";
import { payoutView, recordPayouts, type PayoutKind } from "../src/blox/service.js";
import { BloxTreasury, type TransferOutcome } from "../src/blox/treasury.js";
import { createRuntime } from "../src/runtime.js";

const cmd = process.argv[2] ?? "status";
const cfg = loadConfig();
const env = process.env;
const key = (name: string): Hex => {
  const v = (env[name] ?? "").trim();
  if (!/^(0x)?[0-9a-fA-F]{64}$/.test(v)) {
    console.error(`Set ${name} in .env (a 0x private key, testnet only).`);
    process.exit(1);
  }
  return (v.startsWith("0x") ? v : `0x${v}`) as Hex;
};
const addr = (name: string, fallback?: string): Address => {
  const v = (env[name] ?? fallback ?? "").trim();
  if (!isAddress(v)) {
    console.error(`Set ${name} in .env to an address.`);
    process.exit(1);
  }
  return v as Address;
};

const state = readState();
const chain = env.BLOX_CHAIN || "base-sepolia";
const treasury = new BloxTreasury({
  chain,
  rpcUrl: env.BLOX_RPC_URL || "https://sepolia.base.org",
  ownerKey: key("BLOX_OWNER_KEY"),
  broadcasterKey: key("BLOX_AGENT_KEY"),
  token: addr("BLOX_TOKEN", "0x036CbD53842c5426634e7929541eC2318f3dCF7e"),
  account: (env.BLOX_ACCOUNT as Address | undefined) || (state.blox?.chain === chain ? (state.blox.account as Address) : undefined),
  index: env.BLOX_INDEX ? BigInt(env.BLOX_INDEX) : 0n,
});
const token = addr("BLOX_TOKEN", "0x036CbD53842c5426634e7929541eC2318f3dCF7e");
const log = (line: string) => console.log(`  ${line}`);

console.log(`Bloxchain treasury on ${treasury.network.network} (chain ${treasury.network.chainId})`);
console.log(`  owner ${treasury.owner} signs; agent ${treasury.broadcaster} executes and pays gas`);

const balanceOf = async (who: Address) => {
  const [raw, decimals, symbol] = await Promise.all([
    treasury.client.readContract({ address: token, abi: erc20Abi, functionName: "balanceOf", args: [who] }),
    treasury.client.readContract({ address: token, abi: erc20Abi, functionName: "decimals" }),
    treasury.client.readContract({ address: token, abi: erc20Abi, functionName: "symbol" }),
  ]);
  return { raw, decimals, symbol, text: `${formatUnits(raw, decimals)} ${symbol}` };
};

if (cmd === "provision" || cmd === "demo") {
  const account = await treasury.provision(log);
  writeState({ ...state, blox: { chain, account, owner: treasury.owner } });
  console.log(`  account ${account}: ${treasury.explorer("address", account)}`);
}

if (cmd === "status") {
  if (!treasury.account) {
    console.log("  no account yet: run npm run blox -- provision");
    process.exit(0);
  }
  console.log(`  account ${treasury.account}: ${treasury.explorer("address", treasury.account)}`);
}

if (cmd === "status" || cmd === "demo") {
  const b = await balanceOf(treasury.account!);
  console.log(`  holds ${b.text}`);
  if (cmd === "demo" && b.raw === 0n) {
    console.log(`\nSend some test ${b.symbol} to ${treasury.account} first (https://faucet.circle.com, ${treasury.network.network}), then run the demo again.`);
    process.exit(1);
  }
}

if (cmd === "demo") {
  const b = await balanceOf(treasury.account!);
  const payee = addr("BLOX_PAYEE", treasury.owner);
  const other = addr("BLOX_OTHER_TOKEN", "0x4200000000000000000000000000000000000006");
  const amount = b.raw < 10n ** BigInt(b.decimals - 2) ? b.raw : 10n ** BigInt(b.decimals - 2); // 0.01 of the token
  const outcomes: TransferOutcome[] = [];
  console.log("\nPayouts:");
  outcomes.push(await treasury.transfer({ token, to: payee, amount, signer: "owner", label: `owner-signed payout of ${formatUnits(amount, b.decimals)} ${b.symbol} to ${payee}` }));
  outcomes.push(await treasury.transfer({ token, to: payee, amount, signer: "agent", label: "the agent paying without the owner's signature" }));
  outcomes.push(await treasury.transfer({ token: other, to: payee, amount: 1n, signer: "owner", label: `an owner-signed call on a token outside the policy (${other})` }));
  for (const o of outcomes) {
    console.log(`  ${o.ok ? "✓ allowed" : "⛔ refused"}: ${o.label}${o.reason ? ` (${o.reason})` : ""}${o.link ? `\n      ${o.link}` : ""}`);
  }
  // The app's Treasury page shows these too.
  const kinds: PayoutKind[] = ["signed", "agent", "token"];
  recordPayouts(outcomes.map((o, i) => payoutView(kinds[i]!, o)));
  // Receipts on Hedera too, next to the jobs they pay for.
  try {
    const rt = await createRuntime(cfg);
    for (const o of outcomes) {
      await rt.audit.append("blox.payout", { chain: treasury.network.network, account: treasury.account, ok: o.ok, label: o.label, reason: o.reason, txHash: o.hash, link: o.link });
    }
    if (rt.audit.link) console.log(`\n  logged to ${rt.audit.link}`);
    rt.close();
  } catch {
    /* the Bloxchain receipts stand on their own */
  }
  const expected = outcomes[0]!.ok && !outcomes[1]!.ok && !outcomes[2]!.ok;
  console.log(expected ? "\nThe account allowed the signed payout and refused the other two." : "\nUnexpected outcome: see the reasons above.");
  process.exit(expected ? 0 : 1);
}
