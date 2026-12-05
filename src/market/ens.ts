import { createPublicClient, createWalletClient, encodeFunctionData, http, parseAbi, toHex, type PublicClient } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { sepolia } from "viem/chains";
import { namehash, normalize, packetToBytes } from "viem/ens";

/**
 * ENS text record keys. `url` and `description` are standard (ENSIP-5);
 * the rest are Etherate's, namespaced as ENSIP-5 recommends.
 */
export const KEYS = {
  url: "url",
  description: "description",
  /** On the directory name: the seller names, comma separated. */
  sellers: "com.etherate.sellers",
  /** On the directory name: the HCS audit topic. */
  topic: "com.etherate.topic",
  /** On the directory name: the agent's Hedera account. On a seller: the account it earns into. */
  hedera: "com.etherate.hedera",
  /** On a seller: the account its x402 quotes name as payTo (its own, or the escrow). */
  payTo: "com.etherate.payto",
  network: "com.etherate.network",
  price: "com.etherate.price",
  /** On a seller: its track record, as published by the directory owner. */
  track: "com.etherate.track",
} as const;

export interface EnsReader {
  text(name: string, key: string): Promise<string | null>;
}

export const DEFAULT_ENS_RPC = "https://ethereum-sepolia-rpc.publicnode.com";

/** Reads ENS on Sepolia through the Universal Resolver (ENSv1 and ENSv2 names alike). */
export function viemEnsReader(rpcUrl = DEFAULT_ENS_RPC): EnsReader & { client: PublicClient } {
  const client = createPublicClient({ chain: sepolia, transport: http(rpcUrl) }) as PublicClient;
  return {
    client,
    text: async (name, key) => {
      try {
        return (await client.getEnsText({ name: normalize(name), key })) ?? null;
      } catch {
        return null;
      }
    },
  };
}

export interface EnsSeller {
  name: string;
  url: string;
  /** What the seller's x402 quotes must name as payTo, per ENS. */
  payTo?: string;
  records: Record<string, string>;
}

const SELLER_KEYS = [KEYS.url, KEYS.description, KEYS.payTo, KEYS.hedera, KEYS.network, KEYS.price, KEYS.track] as const;

/** Read the directory: the seller list on the root name, then each seller's records. */
export async function readEnsDirectory(reader: EnsReader, root: string): Promise<{ sellers: EnsSeller[]; root: Record<string, string>; missing: string[] }> {
  const rootRecords: Record<string, string> = {};
  for (const k of [KEYS.sellers, KEYS.topic, KEYS.hedera, KEYS.url, KEYS.description]) {
    const v = await reader.text(root, k);
    if (v) rootRecords[k] = v;
  }
  const names = (rootRecords[KEYS.sellers] ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const sellers: EnsSeller[] = [];
  const missing: string[] = [];
  await Promise.all(
    names.map(async (name) => {
      const records: Record<string, string> = {};
      await Promise.all(
        SELLER_KEYS.map(async (k) => {
          const v = await reader.text(name, k);
          if (v) records[k] = v;
        }),
      );
      if (!records[KEYS.url]) {
        missing.push(name);
        return;
      }
      sellers.push({ name, url: records[KEYS.url]!, payTo: records[KEYS.payTo], records });
    }),
  );
  sellers.sort((a, b) => names.indexOf(a.name) - names.indexOf(b.name));
  return { sellers, root: rootRecords, missing };
}

/** A name as DNS wire-format bytes, as ENSv2 resolvers take it. */
export function dnsEncode(name: string): `0x${string}` {
  return toHex(packetToBytes(normalize(name)));
}

const V2 = parseAbi(["function setText(bytes name, string key, string value)", "function multicall(bytes[] data) returns (bytes[] results)"]);
const V1 = parseAbi(["function setText(bytes32 node, string key, string value)", "function multicall(bytes[] data) returns (bytes[] results)"]);

/**
 * Write text records with the name owner's key: one multicall per name on
 * its current resolver, in ENSv2 form (DNS-encoded name) and, if the resolver
 * is an ENSv1 one, in ENSv1 form (namehash).
 */
export async function writeEnsRecords(args: { rpcUrl?: string; ownerKey: `0x${string}`; name: string; records: Record<string, string> }): Promise<{ txHash: `0x${string}`; resolver: `0x${string}`; version: "v2" | "v1" }> {
  const account = privateKeyToAccount(args.ownerKey);
  const transport = http(args.rpcUrl ?? DEFAULT_ENS_RPC);
  const pub = createPublicClient({ chain: sepolia, transport });
  const wallet = createWalletClient({ chain: sepolia, transport, account });
  const name = normalize(args.name);
  const resolver = await pub.getEnsResolver({ name });
  const entries = Object.entries(args.records);
  const attempt = async (version: "v2" | "v1") => {
    const calls =
      version === "v2"
        ? entries.map(([k, v]) => encodeFunctionData({ abi: V2, functionName: "setText", args: [dnsEncode(name), k, v] }))
        : entries.map(([k, v]) => encodeFunctionData({ abi: V1, functionName: "setText", args: [namehash(name), k, v] }));
    const abi = version === "v2" ? V2 : V1;
    const { request } = await pub.simulateContract({ account, address: resolver, abi, functionName: "multicall", args: [calls] });
    const txHash = await wallet.writeContract(request);
    await pub.waitForTransactionReceipt({ hash: txHash });
    return { txHash, resolver, version };
  };
  try {
    return await attempt("v2");
  } catch (v2err) {
    try {
      return await attempt("v1");
    } catch {
      throw new Error(`could not set records on ${args.name} at resolver ${resolver}: ${v2err instanceof Error ? v2err.message.split("\n")[0] : String(v2err)}. Does this key own the name and hold the text-record role?`);
    }
  }
}
