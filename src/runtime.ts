import { join } from "node:path";
import { describeWorld, takeSnapshot } from "./agent/snapshot.js";
import { MARKET_PATHS } from "./agent/scenarios.js";
import { openAiCompatible, withFallback, type ChatModel } from "./agent/models.js";
import { MemoryLog, type AuditLog } from "./audit/log.js";
import { loadConfig, STATE_DIR, type Config } from "./config.js";
import { toUnits, type Network } from "./core/assets.js";
import { SandboxExecutor } from "./core/executor.js";
import { Toolset } from "./core/toolset.js";
import { defaultFeed, type PriceFeed } from "./demo/prices.js";
import { hederaClient } from "./hedera/client.js";
import { HcsLog } from "./hedera/hcs.js";
import { hashscan } from "./hedera/ids.js";
import { MirrorNode } from "./hedera/mirror.js";
import { SAUCERSWAP } from "./hedera/saucerswap.js";
import { hederaTools } from "./hedera/tools.js";
import { pay } from "./hedera/wallet.js";
import { x402Signer } from "./hedera/x402.js";
import { JobService, type CheckFees, type EscrowDeps, type ToolHooks } from "./jobs/service.js";
import { executeSettlement, SettlementStore } from "./market/escrow.js";
import { parsePrivateKey } from "./hedera/client.js";
import { independenceWarnings, seatsFrom, type Seat } from "./jury/jury.js";
import { Buyer } from "./market/buyer.js";
import { SellerDirectory } from "./market/directory.js";
import { marketTools } from "./market/tools.js";
import { TrackRecord } from "./market/track.js";

export const DEMO_SELLERS = { forecast: "forecast.etherate.eth", volatility: "volatility.etherate.eth", liquidity: "liquidity.etherate.eth" };
export const JURY_SELLER = "jury.etherate.eth";

export interface Runtime {
  config: Config;
  network: Network;
  mirror: MirrorNode;
  feed: PriceFeed;
  hedera?: ReturnType<typeof hederaClient>;
  /** The agent account's EVM address (alias), once resolved. */
  evm?: `0x${string}`;
  buyer?: Buyer;
  directory: SellerDirectory;
  track: TrackRecord;
  seats: Seat[];
  planner?: ChatModel;
  warnings: string[];
  jobs: JobService;
  /** Root audit log (no job context): topic-level events such as scoring. */
  audit: AuditLog;
  name(recipient: string): string;
  tools(hooks?: ToolHooks): Toolset;
  close(): void;
}

/** Everything wired from configuration: one place for the terminal, the API and the sellers. */
export async function createRuntime(config: Config = loadConfig()): Promise<Runtime> {
  const network = config.network;
  const mirror = MirrorNode.for(network);
  const feed = defaultFeed();
  const hedera = config.operator ? hederaClient(network, config.operator) : undefined;
  let evm: `0x${string}` | undefined;
  if (config.operator) {
    try {
      evm = await mirror.evmAddress(config.operator.accountId);
    } catch {
      evm = hedera?.evm;
    }
  }
  const buyer = config.operator ? new Buyer({ network, signer: x402Signer(network, config.operator) }) : undefined;
  const directory = new SellerDirectory(config.sellers);
  const track = new TrackRecord(join(STATE_DIR, "track.json"));
  const seats = seatsFrom(config.jurors);
  const warnings = independenceWarnings(config.planner, config.jurors);
  if (!config.planner) warnings.push("no planner model: set PLANNER_BASE_URL and PLANNER_MODEL");
  if (seats.length === 0) warnings.push("no jurors: set JUROR_1_*, JUROR_2_* and JUROR_3_* to enable plan and work checks");
  else if (seats.length < 3) warnings.push(`only ${seats.length} juror(s) configured; three from different families are recommended`);
  if (!config.operator) warnings.push("no Hedera account: set HEDERA_ACCOUNT_ID and HEDERA_PRIVATE_KEY for live runs");
  if (!config.topicId) warnings.push("no audit topic yet: run `npm run setup` to create one; until then the trail is kept in memory");
  const planner = config.planner
    ? withFallback(openAiCompatible(config.planner), config.plannerFallback ? openAiCompatible(config.plannerFallback) : undefined)
    : undefined;

  const routerId = SAUCERSWAP[network].router;
  const name = (id: string) => {
    if (id === routerId) return "SaucerSwap";
    if (config.escrow && id === config.escrow.accountId) return "escrow (sellers paid by quality)";
    if (config.treasuryAccount && id === config.treasuryAccount) return "Etherate treasury";
    if (config.juryAccount && id === config.juryAccount) return JURY_SELLER;
    return directory.nameOf(id) ?? id;
  };

  const tools = (hooks: ToolHooks = {}) =>
    new Toolset().add(
      ...hederaTools({ network, mirror, feed, account: config.operator?.accountId, evm, client: hedera?.client, swapGas: config.swapGas, onTrade: hooks.onTrade }),
      ...marketTools({ directory, buyer, onPurchase: hooks.onPurchase, track }),
    );

  const root: AuditLog = config.topicId && hedera ? new HcsLog(hedera.client, config.topicId, network) : new MemoryLog();
  const audit = (jobId: string): AuditLog => (root instanceof HcsLog ? root.with({ job: jobId }) : new MemoryLog());

  let fees: CheckFees | undefined;
  if (config.juryAccount && hedera && config.operator) {
    const juryAccount = config.juryAccount;
    const from = config.operator.accountId;
    fees = {
      asset: "USDC",
      planCheck: toUnits("USDC", config.checkPrices.plan),
      workCheck: toUnits("USDC", config.checkPrices.work),
      payTo: juryAccount,
      pay: async (amount, memo) => {
        const txId = await pay(hedera.client, network, from, juryAccount, "USDC", amount, memo);
        return { txId, link: hashscan(network, "transaction", txId) };
      },
    };
  }

  let escrow: EscrowDeps | undefined;
  if (config.escrow && hedera && config.operator) {
    const key = parsePrivateKey(config.escrow.privateKey);
    escrow = {
      account: config.escrow.accountId,
      agent: config.operator.accountId,
      treasury: config.treasuryAccount,
      feeBps: config.marketFeeBps,
      store: new SettlementStore(join(STATE_DIR, "settlements.json")),
      execute: async (s, plan) => {
        const txId = await executeSettlement(hedera.client, key, network, s, plan);
        return { txId, link: hashscan(network, "transaction", txId) };
      },
    };
  }

  const jobs = new JobService({
    network,
    executor: new SandboxExecutor(),
    tools,
    planner,
    seats,
    directory,
    snapshot: () => takeSnapshot({ network, mirror, feed, account: config.operator?.accountId, evm, directory, buyer, demoSellers: DEMO_SELLERS }),
    describe: (snap) => describeWorld(snap, { network, account: config.operator?.accountId, directory, track, paths: MARKET_PATHS }),
    audit,
    name,
    owner: config.ownerAddress as `0x${string}` | undefined,
    feed,
    track,
    fees,
    escrow,
  });

  return {
    config,
    network,
    mirror,
    feed,
    hedera,
    evm,
    buyer,
    directory,
    track,
    seats,
    planner,
    warnings,
    jobs,
    audit: root,
    name,
    tools,
    close: () => hedera?.client.close(),
  };
}

/** Score answers whose horizon has passed and publish each score to the audit trail. */
export async function scoreTrackRecords(rt: Runtime): Promise<number> {
  if (rt.track.due().length === 0) return 0;
  const candles = await rt.feed.candles(300);
  const scored = rt.track.scoreDue(candles);
  for (const r of scored) {
    try {
      await rt.audit.append("track.scored", { seller: r.seller, job: r.job, record: r.id, kind: r.kind, score: r.score, detail: r.detail });
    } catch {
      /* the score is kept locally either way */
    }
  }
  return scored.length;
}
