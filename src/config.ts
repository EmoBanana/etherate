import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { modelFromEnv, type ModelConfig } from "./agent/models.js";
import type { Network } from "./core/assets.js";

/**
 * Load KEY=VALUE lines from a .env file into process.env, without overriding what
 * is already set. Empty values are skipped, so a blank `KEY=` left from the example
 * never hides a value set elsewhere in the file.
 */
export function loadEnvFile(path = ".env"): void {
  if (!existsSync(path)) return;
  for (const raw of readFileSync(path, "utf8").split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const i = line.indexOf("=");
    if (i < 1) continue;
    const key = line.slice(0, i).trim();
    let value = line.slice(i + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) value = value.slice(1, -1).trim();
    if (value && process.env[key] === undefined) process.env[key] = value;
  }
}

/** Non-secret ids written by `npm run setup`: topic, seller accounts. Kept out of git. */
export interface State {
  network?: Network;
  topicId?: string;
  sellers?: { forecast: string; volatility: string; liquidity: string };
  /** Account that receives jury fees. */
  jury?: string;
  /** Holds sellers' fees until a job settles. */
  escrow?: string;
  /** Receives Etherate's cut at settlement. */
  treasury?: string;
  /** The Bloxchain governed treasury on an EVM testnet. */
  blox?: { chain: string; account: string; owner?: string };
}

/** Keys for the accounts `npm run setup` created. Kept out of git. */
export function readKeys(): Record<string, { accountId: string; privateKey: string }> {
  const p = join(STATE_DIR, "keys.json");
  return existsSync(p) ? (JSON.parse(readFileSync(p, "utf8")) as Record<string, { accountId: string; privateKey: string }>) : {};
}

export const STATE_DIR = ".etherate";

export function readState(): State {
  const p = join(STATE_DIR, "state.json");
  return existsSync(p) ? (JSON.parse(readFileSync(p, "utf8")) as State) : {};
}

export function writeState(state: State): void {
  mkdirSync(STATE_DIR, { recursive: true });
  writeFileSync(join(STATE_DIR, "state.json"), JSON.stringify(state, null, 2) + "\n");
}

export interface Config {
  network: Network;
  operator?: { accountId: string; privateKey: string };
  ownerAddress?: string;
  topicId?: string;
  facilitatorUrl: string;
  sellers: { name: string; url: string }[];
  /** True when SELLERS was set explicitly. */
  sellersFromEnv: boolean;
  sellerAccounts?: State["sellers"];
  juryAccount?: string;
  /** The escrow account and its key, for paying sellers at settlement. */
  escrow?: { accountId: string; privateKey: string };
  treasuryAccount?: string;
  /** Etherate's cut of what sellers earn, in basis points. */
  marketFeeBps: number;
  planner?: ModelConfig;
  plannerFallback?: ModelConfig;
  jurors: ModelConfig[];
  /** USDC per verdict, paid to the jury account when a check is given. */
  checkPrices: { plan: string; work: string };
  swapGas?: number;
  apiPort: number;
  /** Where outside agents reach this machine (a tunnel URL), for ENS url records. */
  publicUrl?: string;
  /** ENS name whose records list the sellers (Sepolia), instead of SELLERS. */
  ensDirectory?: string;
  ensRpcUrl?: string;
  /** Seller ports for the built-in demo sellers and the jury seller. */
  sellerPorts: { forecast: number; volatility: number; liquidity: number; jury: number };
}

const DEFAULT_SELLERS = [
  { name: "forecast.etherate.eth", url: "http://localhost:4101" },
  { name: "volatility.etherate.eth", url: "http://localhost:4102" },
  { name: "liquidity.etherate.eth", url: "http://localhost:4103" },
];

/** Local planners load and write slowly: give them longer unless a timeout was set. */
function withTimeout(m: ModelConfig | null, ms: number): ModelConfig | undefined {
  return m ? { ...m, timeoutMs: m.timeoutMs ?? ms } : undefined;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  loadEnvFile();
  const state = readState();
  const network = (env.HEDERA_NETWORK === "mainnet" ? "hedera:mainnet" : "hedera:testnet") as Network;
  const sellers = env.SELLERS
    ? env.SELLERS.split(",")
        .map((p) => p.trim())
        .filter(Boolean)
        .map((p) => ({ name: p.slice(0, p.indexOf("=")).trim(), url: p.slice(p.indexOf("=") + 1).trim() }))
    : DEFAULT_SELLERS;
  const jurors = [1, 2, 3].map((n) => modelFromEnv(`JUROR_${n}_`, env)).filter((m): m is ModelConfig => m !== null);
  return {
    network,
    operator: env.HEDERA_ACCOUNT_ID && env.HEDERA_PRIVATE_KEY ? { accountId: env.HEDERA_ACCOUNT_ID, privateKey: env.HEDERA_PRIVATE_KEY } : undefined,
    ownerAddress: env.OWNER_ADDRESS || undefined,
    topicId: env.HEDERA_TOPIC_ID || state.topicId,
    facilitatorUrl: env.X402_FACILITATOR_URL || "https://api.testnet.blocky402.com",
    sellers,
    sellersFromEnv: Boolean(env.SELLERS),
    sellerAccounts: state.sellers,
    juryAccount: env.JURY_ACCOUNT_ID || state.jury,
    escrow: state.escrow && readKeys().escrow?.accountId === state.escrow ? readKeys().escrow : undefined,
    treasuryAccount: state.treasury,
    marketFeeBps: Number(env.MARKET_FEE_BPS || 1000),
    planner: withTimeout(modelFromEnv("PLANNER_", env), 300_000),
    plannerFallback: modelFromEnv("PLANNER_FALLBACK_", env) ?? undefined,
    jurors,
    checkPrices: { plan: env.PLAN_CHECK_PRICE || "0.05", work: env.WORK_CHECK_PRICE || "0.02" },
    swapGas: env.SWAP_GAS ? Number(env.SWAP_GAS) : undefined,
    apiPort: Number(env.PORT || 8787),
    publicUrl: env.PUBLIC_URL ? env.PUBLIC_URL.replace(/\/$/, "") : undefined,
    ensDirectory: env.ENS_DIRECTORY || undefined,
    ensRpcUrl: env.ENS_RPC_URL || undefined,
    sellerPorts: {
      forecast: Number(env.SELLER_1_PORT || 4101),
      volatility: Number(env.SELLER_2_PORT || 4102),
      liquidity: Number(env.SELLER_3_PORT || 4103),
      jury: Number(env.JURY_PORT || 4104),
    },
  };
}
