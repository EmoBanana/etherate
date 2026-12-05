/** Hedera entity id (0.0.n) to its long-zero EVM address, and back. */
export function entityToEvm(id: string): `0x${string}` {
  const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(id.trim());
  if (!m) throw new Error(`not a Hedera entity id: ${id}`);
  if (m[1] !== "0" || m[2] !== "0") throw new Error(`only shard 0 realm 0 is supported: ${id}`);
  return `0x${BigInt(m[3]!).toString(16).padStart(40, "0")}`;
}

export function evmToEntity(address: string): string {
  const hex = address.toLowerCase().replace(/^0x/, "");
  if (!/^[0-9a-f]{40}$/.test(hex)) throw new Error(`not an EVM address: ${address}`);
  if (!hex.startsWith("000000000000000000000000")) throw new Error(`not a long-zero address: ${address}`);
  return `0.0.${BigInt("0x" + hex).toString()}`;
}

/** "0.0.123@1700000000.000000001" -> "0.0.123-1700000000-000000001", the form explorers and the mirror node use. */
export function mirrorTxId(txId: string): string {
  const m = /^(\d+\.\d+\.\d+)@(\d+)\.(\d+)$/.exec(txId.trim());
  return m ? `${m[1]}-${m[2]}-${m[3]}` : txId.trim();
}

export function hashscan(network: string, kind: "transaction" | "topic" | "account" | "token" | "contract", id: string): string {
  const net = network.endsWith("mainnet") ? "mainnet" : "testnet";
  return `https://hashscan.io/${net}/${kind}/${encodeURIComponent(kind === "transaction" ? mirrorTxId(id) : id)}`;
}
