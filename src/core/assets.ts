import type { Asset } from "./types.js";

export type Network = "hedera:testnet" | "hedera:mainnet";

export interface AssetInfo {
  symbol: Asset;
  decimals: number;
  /** Hedera token id per network; HBAR is "0.0.0". */
  ids: Partial<Record<Network, string>>;
}

const registry = new Map<Asset, AssetInfo>([
  ["HBAR", { symbol: "HBAR", decimals: 8, ids: { "hedera:testnet": "0.0.0", "hedera:mainnet": "0.0.0" } }],
  ["USDC", { symbol: "USDC", decimals: 6, ids: { "hedera:testnet": "0.0.429274", "hedera:mainnet": "0.0.456858" } }],
  ["SAUCE", { symbol: "SAUCE", decimals: 6, ids: { "hedera:testnet": "0.0.1183558", "hedera:mainnet": "0.0.731861" } }],
]);

export function registerAsset(info: AssetInfo): void {
  registry.set(info.symbol, info);
}

export function assetInfo(asset: Asset): AssetInfo {
  const info = registry.get(asset);
  if (!info) throw new Error(`unknown asset ${asset}`);
  return info;
}

export function knownAssets(): AssetInfo[] {
  return [...registry.values()];
}

/** Find the symbol for a Hedera token id on a network. */
export function assetById(network: Network, id: string): AssetInfo | undefined {
  return [...registry.values()].find((a) => a.ids[network] === id);
}

/** "1.5" HBAR -> 150000000n, without going through floating point. */
export function toUnits(asset: Asset, amount: string | number): bigint {
  const { decimals } = assetInfo(asset);
  const text = typeof amount === "number" ? amount.toFixed(decimals) : amount.trim();
  const m = /^(\d+)(?:\.(\d+))?$/.exec(text);
  if (!m) throw new Error(`not a decimal amount: ${amount}`);
  const whole = m[1]!;
  const frac = (m[2] ?? "").slice(0, decimals).padEnd(decimals, "0");
  return BigInt(whole) * 10n ** BigInt(decimals) + BigInt(frac || "0");
}

/** 150000000n HBAR -> "1.5". */
export function fromUnits(asset: Asset, amount: bigint): string {
  const { decimals } = assetInfo(asset);
  const neg = amount < 0n;
  const abs = neg ? -amount : amount;
  const base = 10n ** BigInt(decimals);
  const whole = abs / base;
  const frac = (abs % base).toString().padStart(decimals, "0").replace(/0+$/, "");
  return `${neg ? "-" : ""}${whole}${frac ? "." + frac : ""}`;
}

/** 150000000n HBAR -> "1.5 HBAR". */
export function formatAmount(asset: Asset, amount: bigint): string {
  return `${fromUnits(asset, amount)} ${asset}`;
}
