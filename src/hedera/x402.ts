import { createClientHederaSigner, type ClientHederaSigner } from "@x402/hedera";
import type { Network } from "../core/assets.js";
import { parsePrivateKey, type Operator } from "./client.js";

/** Signs x402 payments (partially signed Hedera transfers) from the agent's account. */
export function x402Signer(network: Network, op: Operator): ClientHederaSigner {
  return createClientHederaSigner(op.accountId, parsePrivateKey(op.privateKey), { network });
}
