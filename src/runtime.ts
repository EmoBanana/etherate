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
import { treasuryFromEnv, type TreasuryService } from "./blox/service.js";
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
import { bazaarTools } from "./market/bazaar.js";
import type { Tool } from "./core/types.js";
import { viemEnsReader } from "./market/ens.js";
import { TrackRecord } from "./market/track.js";

export interface SellerNames {
  forecast: string;
  volatility: string;
  liquidity: string;
  jury: string;
}

/** The built-in sellers' names: subnames of the ENS directory when there is one. */
export function sellerNames(root = "etherate.eth"): SellerNames {
  return { forecast: `forecast.${root}`, volatility: `volatility.${root}`, liquidity: `liquidity.${root}`, jury: `jury.${root}` };
}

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
  /** Names of the built-in sellers and the jury. */
  sellers: SellerNames;
  /** Etherate's treasury on Bloxchain, when BLOX_* is set (or simulated in paper mode). */
  treasury?: TreasuryService;
  tools(hooks?: ToolHooks): Toolset;
  close(): void;
}

/** Where the built-in sellers listen when SELLERS is not set. */
export function defaultSellers(config: Config): { name: string; url: string }[] {
  const n = sellerNames(config.ensDirectory);
  const p = config.sellerPorts;
  return [
    { name: n.forecast, url: `http://localhost:${p.forecast}` },
    { name: n.volatility, url: `http://localhost:${p.volatility}` },
    { name: n.liquidity, url: `http://localhost:${p.liquidity}` },
  ];
}

/** Everything wired from configuration: one place for the terminal, the API and the sellers. */
export async function createRuntime(config: Config = loadConfig(), opts: { paper?: boolean } = {}): Promise<Runtime> {
  if (opts.paper) return createPaperRuntime(config);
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
  let directory = new SellerDirectory(config.sellersFromEnv ? config.sellers : defaultSellers(config));
  if (config.ensDirectory) {
    try {
      directory = await SellerDirectory.fromEns(viemEnsReader(config.ensRpcUrl), config.ensDirectory);
    } catch (err) {
      console.warn(`ENS directory ${config.ensDirectory} could not be read (${err instanceof Error ? err.message : String(err)}); using SELLERS instead`);
    }
  }
  const track = new TrackRecord(join(STATE_DIR, "track.json"));
  const seats = seatsFrom(config.jurors);
  const warnings = independenceWarnings(config.planner, config.jurors);
  if (!config.planner) warnings.push("no planner model: set PLANNER_BASE_URL and PLANNER_MODEL");
  if (seats.length === 0) warnings.push("no jurors: set JUROR_1_*, JUROR_2_* and JUROR_3_* to enable plan and work checks");
  else if (seats.length < 3) warnings.push(`only ${seats.length} juror(s) configured; three from different families are recommended`);
  if (!config.operator) warnings.push("no Hedera account: set HEDERA_ACCOUNT_ID and HEDERA_PRIVATE_KEY for live runs");
  if (!config.topicId) warnings.push("no audit topic yet: run `npm run setup` to create one; until then the trail is kept in memory");
  if (directory.ens?.missing.length) warnings.push(`ENS names without a url record: ${directory.ens.missing.join(", ")} (run npm run ens)`);
  if (config.ensDirectory && !directory.ens) warnings.push(`ENS_DIRECTORY ${config.ensDirectory} could not be read`);
  const planner = config.planner
    ? withFallback(openAiCompatible(config.planner), config.plannerFallback ? openAiCompatible(config.plannerFallback) : undefined)
    : undefined;
  const mcp = await loadMcpTools(warnings);

  const names = sellerNames(config.ensDirectory);
  const bazaarNames = new Map<string, string>();
  const routerId = SAUCERSWAP[network].router;
  const name = (id: string) => {
    if (id === routerId) return "SaucerSwap";
    if (config.escrow && id === config.escrow.accountId) return "escrow (sellers paid by quality)";
    if (config.treasuryAccount && id === config.treasuryAccount) return "Etherate treasury";
    if (config.juryAccount && id === config.juryAccount) return names.jury;
    return directory.nameOf(id) ?? bazaarNames.get(id) ?? id;
  };

  const tools = (hooks: ToolHooks = {}) =>
    new Toolset().add(
      ...hederaTools({ network, mirror, feed, account: config.operator?.accountId, evm, client: hedera?.client, swapGas: config.swapGas, onTrade: hooks.onTrade }),
      ...marketTools({ directory, buyer, onPurchase: hooks.onPurchase, track }),
      ...bazaarTools({ listing: () => hooks.snapshot?.bazaar ?? [], buyer, onPurchase: hooks.onPurchase }),
      ...mcp.tools,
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
    snapshot: async () => {
      const snap = await takeSnapshot({
        network,
        mirror,
        feed,
        account: config.operator?.accountId,
        evm,
        directory,
        buyer,
        demoSellers: names,
        facilitatorUrl: process.env.BAZAAR === "off" ? undefined : config.facilitatorUrl,
        ownResources: [...directory.list().map((e) => e.url), ...(config.publicUrl ? [config.publicUrl] : [])],
      });
      for (const b of snap.bazaar ?? []) bazaarNames.set(b.payTo, b.name);
      return snap;
    },
    describe: (snap) => describeWorld(snap, { network, account: config.operator?.accountId, directory, track, paths: MARKET_PATHS }),
    audit,
    name,
    owner: config.ownerAddress as `0x${string}` | undefined,
    feed,
    track,
    fees,
    escrow,
  });

  let treasury: TreasuryService | undefined;
  try {
    treasury = await treasuryFromEnv({ audit: root });
  } catch (err) {
    warnings.push(`Bloxchain treasury: ${err instanceof Error ? err.message : String(err)}`);
  }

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
    sellers: names,
    treasury,
    tools,
    close: () => {
      hedera?.client.close();
      mcp.close();
    },
  };
}

/** Every MCP server in mcp.json, connected, as plan tools. Failures become warnings, not crashes. */
async function loadMcpTools(warnings: string[]): Promise<{ tools: Tool[]; close(): void }> {
  const { connectMcp, loadMcpConfig, mcpTools } = await import("./mcp/tools.js");
  const tools: Tool[] = [];
  const clients: { close(): Promise<void> }[] = [];
  for (const spec of loadMcpConfig()) {
    try {
      const client = await connectMcp(spec);
      clients.push(client);
      const r = await mcpTools(spec, client);
      tools.push(...r.tools);
      if (r.skipped.length) warnings.push(`MCP ${spec.name}: ${r.tools.length} tool(s) exposed; ${r.skipped.length} kept out (not read-only, not allowed, or over maxTools)`);
    } catch (err) {
      warnings.push(`MCP ${spec.name} did not connect: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  return { tools, close: () => clients.forEach((c) => void c.close().catch(() => undefined)) };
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

/**
 * Paper mode: the whole flow (planner, dry runs, jury, signature, run, receipts)
 * with nothing moving and no keys needed. Without a planner or jurors
 * configured it uses canned ones. Any wallet may sign; it becomes the owner of
 * record for that job.
 */
async function createPaperRuntime(config: Config): Promise<Runtime> {
  const { cannedPlanner, cannedSeats, paperDirectory, paperSnapshot, paperTools, tryHistory } = await import("./paper.js");
  const { demoSellers } = await import("./demo/sellers.js");
  const network = config.network;
  const mirror = MirrorNode.for(network);
  const feed = defaultFeed();
  const names = sellerNames(config.ensDirectory);
  const specs = demoSellers({ network, payTo: { forecast: "0.0.5001", volatility: "0.0.5002", liquidity: "0.0.5003" }, feed, mirror, names });
  const directory = paperDirectory(new SellerDirectory(defaultSellers(config)), specs);
  const track = new TrackRecord(join(STATE_DIR, "paper-track.json"));
  const seats = config.jurors.length ? seatsFrom(config.jurors) : cannedSeats();
  const planner = config.planner
    ? withFallback(openAiCompatible(config.planner), config.plannerFallback ? openAiCompatible(config.plannerFallback) : undefined)
    : cannedPlanner;
  const routerId = SAUCERSWAP[network].router;
  const name = (id: string) => (id === routerId ? "SaucerSwap" : (directory.nameOf(id) ?? id));
  const snapshot = async () => paperSnapshot({ network, price: 0.2, history: await tryHistory(feed), specs, demoSellers: names });
  const fallback = () => paperSnapshot({ network, price: 0.2, specs, demoSellers: names });
  const tools = (hooks: ToolHooks = {}) =>
    new Toolset().add(...paperTools([...hederaTools({ network, mirror, feed }), ...marketTools({ directory, track })], hooks, { fallback, speed: Number(process.env.PAPER_SPEED || 30) }));
  const warnings = [
    "paper mode: nothing moves on any chain; transactions are simulated",
    ...(config.planner ? [] : ["paper mode: no planner configured, so every job gets the worked example plan"]),
    ...(config.jurors.length ? [] : ["paper mode: no jurors configured, so canned jurors vote"]),
  ];
  const jobs = new JobService({
    network,
    executor: new SandboxExecutor(),
    tools,
    planner,
    seats,
    directory,
    snapshot,
    describe: (snap) => describeWorld(snap, { network, directory, track, paths: MARKET_PATHS }),
    audit: () => new MemoryLog(),
    name,
    owner: config.ownerAddress as `0x${string}` | undefined,
    anySigner: true,
    feed,
    track,
  });
  const treasury = await treasuryFromEnv({ paper: true });
  return { config, network, mirror, feed, directory, track, seats, planner, warnings, jobs, audit: new MemoryLog(), name, sellers: names, treasury, tools, close: () => undefined };
}
