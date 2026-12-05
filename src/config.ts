import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { modelFromEnv, type ModelConfig } from "./agent/models.js";
import type { Network } from "./core/assets.js";

/** Load KEY=VALUE lines from a .env file into process.env, without overriding what is already set. */
export function loadEnvFile(path = ".env"): void {
  if (!existsSync(path)) return;
  for (const raw of readFileSync(path, "utf8").split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const i = line.indexOf("=");
    if (i < 1) continue;
    const key = line.slice(0, i).trim();
    let value = line.slice(i + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) value = value.slice(1, -1);
    if (process.env[key] === undefined) process.env[key] = value;
  }
}

/** Non-secret ids written by `npm run setup`: topic, seller accounts. Kept out of git. */
export interface State {
  network?: Network;
  topicId?: string;
  sellers?: { forecast: string; volatility: string; liquidity: string };
}

export const STATE_DIR = ".etherate";

export function readState(): State {
  const p = join(STATE_DIR, "state.json");
  return existsSync(p) ? (JSON.parse(readFileSync(p, "utf8")) as State) : {};
}

export interface Config {
  network: Network;
  operator?: { accountId: string; privateKey: string };
  ownerAddress?: string;
  topicId?: string;
  facilitatorUrl: string;
  sellers: { name: string; url: string }[];
  sellerAccounts?: State["sellers"];
  planner?: ModelConfig;
  jurors: ModelConfig[];
  apiPort: number;
}

const DEFAULT_SELLERS = [
  { name: "forecast.etherate.eth", url: "http://localhost:4101" },
  { name: "volatility.etherate.eth", url: "http://localhost:4102" },
  { name: "liquidity.etherate.eth", url: "http://localhost:4103" },
];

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
    sellerAccounts: state.sellers,
    planner: modelFromEnv("PLANNER_", env) ?? undefined,
    jurors,
    apiPort: Number(env.PORT || 8787),
  };
}
