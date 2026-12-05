import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import type { ChatModel } from "../../src/agent/models.js";
import { MemoryLog } from "../../src/audit/log.js";
import { SandboxExecutor } from "../../src/core/executor.js";
import { JobService, type JobDeps } from "../../src/jobs/service.js";
import type { Seat } from "../../src/jury/jury.js";
import { SellerDirectory } from "../../src/market/directory.js";
import { TrackRecord } from "../../src/market/track.js";
import { testToolset } from "./tools.js";
import { fakeFeed, snapshot } from "./world.js";

export const PLAN = `const p = await api.market.price({ base: "HBAR", quote: "USDC" });
const min = BigInt(Math.floor(p * 100 * 0.95 * 1e6));
await api.dex.swap({ sell: "HBAR", sellAmount: 100_00000000n, buy: "USDC", minBuyAmount: min });
return { price: p, minimum: min };`;

const vote = (verdict = "pass") => JSON.stringify({ verdict, confidence: 0.9, reason: "It swaps HBAR for USDC as the goal says." });
export const jurors = (verdict = "pass"): Seat[] =>
  ["deepseek", "moonshot", "minimax"].map((family, i) => ({ id: `juror-${i + 1}`, family, model: `${family}-test`, chat: async () => vote(verdict) }));

export function jobHarness(over: Partial<JobDeps> = {}) {
  const owner = privateKeyToAccount(generatePrivateKey());
  const stranger = privateKeyToAccount(generatePrivateKey());
  const swaps: unknown[] = [];
  const planner: ChatModel = async () => "```js\n" + PLAN + "\n```";
  const deps: JobDeps = {
    network: "hedera:testnet",
    executor: new SandboxExecutor(),
    tools: (hooks) =>
      testToolset({
        price: async () => 0.2,
        swapped: (a) => {
          const s = a as { sellAmount: bigint; minBuyAmount: bigint };
          swaps.push(a);
          hooks.onTrade?.({ at: new Date().toISOString(), sell: "HBAR", buy: "USDC", sold: s.sellAmount, bought: s.minBuyAmount + 100_000n, txId: "0.0.11730923@1796479000.000000001" });
        },
      }),
    planner,
    seats: jurors(),
    directory: new SellerDirectory([]),
    snapshot: async () => snapshot(),
    describe: () => "A test world.",
    audit: () => new MemoryLog(),
    name: (id) => (id === "saucerswap" ? "SaucerSwap" : id),
    owner: owner.address,
    feed: fakeFeed(),
    track: new TrackRecord(),
    ...over,
  };
  return { svc: new JobService(deps), owner, stranger, swaps, deps };
}
