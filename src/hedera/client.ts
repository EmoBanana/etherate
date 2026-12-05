import { AccountId, Client, PrivateKey } from "@hiero-ledger/sdk";
import type { Network } from "../core/assets.js";
import { entityToEvm } from "./ids.js";

export interface Operator {
  accountId: string;
  privateKey: string;
}

/** An SDK client that pays fees and signs as the operator account (ECDSA key). */
export function hederaClient(network: Network, op: Operator): { client: Client; key: PrivateKey; accountId: string; evm: `0x${string}` } {
  const key = parsePrivateKey(op.privateKey);
  const client = (network === "hedera:mainnet" ? Client.forMainnet() : Client.forTestnet()).setOperator(AccountId.fromString(op.accountId), key);
  return { client, key, accountId: op.accountId, evm: entityToEvm(op.accountId) };
}

export function parsePrivateKey(text: string): PrivateKey {
  const t = text.trim();
  // DER-encoded keys start with 30...; raw hex (with or without 0x) is treated as ECDSA, which Hedera recommends for EVM use.
  if (/^(0x)?[0-9a-fA-F]{64}$/.test(t)) return PrivateKey.fromStringECDSA(t.replace(/^0x/, ""));
  return PrivateKey.fromStringDer(t);
}
