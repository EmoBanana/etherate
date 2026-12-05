import { AccountBalanceQuery, ContractExecuteTransaction, ContractId, Hbar, type Client } from "@hiero-ledger/sdk";
import { hexToBytes } from "viem";
import { assetInfo, formatAmount, type Network } from "../core/assets.js";
import { fromScenario } from "../core/toolset.js";
import type { Asset, Effect, Tool } from "../core/types.js";
import type { Candle, PriceFeed } from "../demo/prices.js";
import { entityToEvm, hashscan } from "./ids.js";
import type { MirrorNode } from "./mirror.js";
import { decodeSwapOutput, quoteExactInput, SAUCERSWAP, swapCalldata } from "./saucerswap.js";
import { approveToken, balanceOf, pay } from "./wallet.js";

export interface Trade {
  at: string;
  sell: Asset;
  buy: Asset;
  sold: bigint;
  bought: bigint;
  txId: string;
}

export interface HederaToolsOptions {
  network: Network;
  mirror: MirrorNode;
  feed: PriceFeed;
  /** The agent's account: it holds the funds, swaps and pays. */
  account?: string;
  /** The account's EVM address (its alias for ECDSA accounts): swap output goes here. */
  evm?: `0x${string}`;
  /** SDK client signing as `account`, for live writes. */
  client?: Client;
  swapGas?: number;
  maxSleepSeconds?: number;
  onTrade?: (t: Trade) => void;
}

const ACCOUNT_ID = /^\d+\.\d+\.\d+$/;
const iso = (ms: number) => new Date(ms).toISOString();
const fmt = (asset: Asset, amount: bigint) => formatAmount(asset, amount);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function asset(x: unknown, field: string): Asset {
  if (typeof x !== "string") throw new Error(`${field} must be an asset symbol`);
  assetInfo(x);
  return x;
}

function units(x: unknown, field: string, allowZero = false): bigint {
  if (typeof x !== "bigint") throw new Error(`${field} must be a bigint in smallest units, like 100_00000000n for 100 HBAR`);
  if (x < 0n || (!allowZero && x === 0n)) throw new Error(`${field} must be above zero`);
  return x;
}

const args = (a: unknown) => (a && typeof a === "object" ? (a as Record<string, unknown>) : {});

interface SwapArgs {
  sell: Asset;
  buy: Asset;
  sellAmount: bigint;
  minBuyAmount: bigint;
}

function swapArgs(raw: unknown): SwapArgs {
  const a = args(raw);
  const s: SwapArgs = { sell: asset(a.sell, "sell"), buy: asset(a.buy, "buy"), sellAmount: units(a.sellAmount, "sellAmount"), minBuyAmount: 0n };
  if (s.sell === s.buy) throw new Error("sell and buy must differ");
  if (typeof a.minBuyAmount !== "bigint" || a.minBuyAmount <= 0n) {
    throw new Error("minBuyAmount must be a bigint above zero: get a quote with api.dex.quote and allow for slippage");
  }
  s.minBuyAmount = a.minBuyAmount;
  return s;
}

/**
 * Hedera as plan tools: prices, SaucerSwap quotes and swaps, balances,
 * payments and time. Writes describe their effect before acting, so the
 * guard holds them to the signed card.
 */
export function hederaTools(opts: HederaToolsOptions): Tool[] {
  const { network, mirror, feed } = opts;
  const router = SAUCERSWAP[network].router;
  const maxSleep = opts.maxSleepSeconds ?? 3600;
  const live = () => {
    if (!opts.client || !opts.account) throw new Error("no Hedera account is configured for live runs");
    return { client: opts.client, account: opts.account };
  };

  const swapEffect = (s: SwapArgs): Effect => ({
    tool: "dex.swap",
    out: [{ asset: s.sell, amount: s.sellAmount, to: router }],
    in: [{ asset: s.buy, amount: s.minBuyAmount }],
    label: `swap ${fmt(s.sell, s.sellAmount)} for at least ${fmt(s.buy, s.minBuyAmount)} on SaucerSwap`,
  });

  const price: Tool<unknown, { price: number; asOf: string }> = {
    name: "market.price",
    kind: "read",
    description: "The latest HBAR price in US dollars, from one-minute exchange candles.",
    input: "{}",
    output: "{ price: number; asOf: string }",
    dry: (_a, ctx) => {
      const p = fromScenario<number | { price: number }>(ctx.scenario, "market.price", {}, ctx.clock);
      return { price: typeof p === "number" ? p : p.price, asOf: iso(ctx.clock.now()) };
    },
    live: async () => {
      const c = await feed.candles(2);
      const last = c[c.length - 1];
      if (!last) throw new Error(`no price data from ${feed.source}`);
      return { price: last.c, asOf: iso(Date.now()) };
    },
  };

  const candles: Tool<unknown, Candle[]> = {
    name: "market.candles",
    kind: "read",
    description: "Recent one-minute HBAR/USD candles, oldest first. t is unix seconds at the start of the minute.",
    input: "{ minutes: number }",
    output: "{ t: number; o: number; h: number; l: number; c: number; v: number }[]",
    dry: (a, ctx) => {
      const minutes = Math.max(1, Math.min(300, Math.floor(Number(args(a).minutes) || 60)));
      return fromScenario<Candle[]>(ctx.scenario, "market.candles", { minutes }, ctx.clock);
    },
    live: async (a) => feed.candles(Math.max(1, Math.min(300, Math.floor(Number(args(a).minutes) || 60)))),
  };

  const quote: Tool<unknown, { buyAmount: bigint; fee: number }> = {
    name: "dex.quote",
    kind: "read",
    description: "What a SaucerSwap swap would return right now, across fee tiers. Free; moves nothing.",
    input: "{ sell: Asset; buy: Asset; sellAmount: bigint }",
    output: "{ buyAmount: bigint; fee: number }",
    dry: (raw, ctx) => {
      const a = args(raw);
      const q = { sell: asset(a.sell, "sell"), buy: asset(a.buy, "buy"), sellAmount: units(a.sellAmount, "sellAmount") };
      return fromScenario<{ buyAmount: bigint; fee: number }>(ctx.scenario, "dex.quote", q, ctx.clock);
    },
    live: async (raw) => {
      const a = args(raw);
      const q = await quoteExactInput(mirror, network, { sell: asset(a.sell, "sell"), buy: asset(a.buy, "buy"), sellAmount: units(a.sellAmount, "sellAmount"), from: opts.evm });
      return { buyAmount: q.buyAmount, fee: q.fee };
    },
  };

  const swap: Tool<unknown, { bought: bigint; txId: string }> = {
    name: "dex.swap",
    kind: "write",
    description:
      "Swap on SaucerSwap. If it would return less than minBuyAmount it is not made, and nothing moves; the call throws, so catch it to carry on.",
    input: "{ sell: Asset; buy: Asset; sellAmount: bigint; minBuyAmount: bigint }",
    output: "{ bought: bigint; txId: string }",
    dry: (raw, ctx) => {
      const s = swapArgs(raw);
      ctx.record(swapEffect(s));
      const q = fromScenario<{ buyAmount: bigint }>(ctx.scenario, "dex.quote", { sell: s.sell, buy: s.buy, sellAmount: s.sellAmount }, ctx.clock);
      if (q.buyAmount < s.minBuyAmount) {
        throw new Error(`not swapped: SaucerSwap would return ${fmt(s.buy, q.buyAmount)}, less than the minimum ${fmt(s.buy, s.minBuyAmount)}`);
      }
      return { bought: q.buyAmount, txId: "dry-run" };
    },
    live: async (raw, ctx) => {
      const s = swapArgs(raw);
      const { client, account } = live();
      const effect = swapEffect(s);
      ctx.admit(effect);
      const recipient = opts.evm ?? entityToEvm(account);
      if (s.sell !== "HBAR") await approveToken(client, network, account, router, s.sell, s.sellAmount);
      const q = await quoteExactInput(mirror, network, { sell: s.sell, buy: s.buy, sellAmount: s.sellAmount, from: recipient });
      if (q.buyAmount < s.minBuyAmount) {
        throw new Error(`not swapped: SaucerSwap now returns ${fmt(s.buy, q.buyAmount)}, less than the minimum ${fmt(s.buy, s.minBuyAmount)}`);
      }
      const { data, value } = swapCalldata(network, { ...s, fee: q.fee, recipient, deadline: BigInt(Math.floor(Date.now() / 1000) + 300) });
      let gas = opts.swapGas ?? 0;
      if (!gas) {
        try {
          const est = Number(BigInt(await mirror.call(entityToEvm(router), data, { from: recipient, value, estimate: true })));
          gas = Math.min(15_000_000, Math.ceil(est * 1.3));
        } catch {
          gas = 1_500_000;
        }
      }
      const tx = new ContractExecuteTransaction()
        .setContractId(ContractId.fromString(router))
        .setGas(gas)
        .setFunctionParameters(hexToBytes(data))
        .setMaxTransactionFee(new Hbar(20));
      if (value > 0n) tx.setPayableAmount(Hbar.fromTinybars(value.toString()));
      const resp = await tx.execute(client);
      const txId = resp.transactionId.toString();
      let bought: bigint;
      try {
        const record = await resp.getRecord(client);
        const bytes = record.contractFunctionResult?.bytes;
        const hex = bytes && bytes.length ? (`0x${Buffer.from(bytes).toString("hex")}` as `0x${string}`) : null;
        bought = (hex && decodeSwapOutput(hex, s.sell, s.buy)) ?? s.minBuyAmount;
      } catch (err) {
        throw new Error(`swap ${txId} failed: ${err instanceof Error ? err.message : String(err)}`);
      }
      ctx.note({ label: `${effect.label}; got ${fmt(s.buy, bought)}`, txId, link: hashscan(network, "transaction", txId) });
      opts.onTrade?.({ at: iso(Date.now()), sell: s.sell, buy: s.buy, sold: s.sellAmount, bought, txId });
      return { bought, txId };
    },
  };

  const balance: Tool<unknown, bigint> = {
    name: "wallet.balance",
    kind: "read",
    description: "The agent account's balance of an asset, in smallest units.",
    input: "{ asset: Asset }",
    output: "bigint",
    dry: (raw, ctx) => {
      const a = asset(args(raw).asset, "asset");
      const start = fromScenario<bigint | Record<string, bigint>>(ctx.scenario, "wallet.balance", { asset: a }, ctx.clock);
      let b = typeof start === "bigint" ? start : (start[a] ?? 0n);
      for (const e of ctx.effects) {
        for (const o of e.out) if (o.asset === a) b -= o.amount;
        for (const i of e.in) if (i.asset === a) b += i.amount;
      }
      return b < 0n ? 0n : b;
    },
    live: async (raw) => {
      const a = asset(args(raw).asset, "asset");
      const { account } = { account: opts.account ?? "" };
      if (!account) throw new Error("no Hedera account is configured");
      if (a === "HBAR" && opts.client) {
        const b = await new AccountBalanceQuery().setAccountId(account).execute(opts.client);
        return BigInt(b.hbars.toTinybars().toString());
      }
      return balanceOf(mirror, network, account, a);
    },
  };

  const send: Tool<unknown, { txId: string }> = {
    name: "wallet.pay",
    kind: "write",
    description: "Send HBAR or a token from the agent account to a Hedera account (0.0.x).",
    input: "{ to: string; asset: Asset; amount: bigint; memo?: string }",
    output: "{ txId: string }",
    dry: (raw, ctx) => {
      const p = payArgs(raw);
      ctx.record(payEffect(p));
      return { txId: "dry-run" };
    },
    live: async (raw, ctx) => {
      const p = payArgs(raw);
      const { client, account } = live();
      const effect = payEffect(p);
      ctx.admit(effect);
      const txId = await pay(client, network, account, p.to, p.asset, p.amount, p.memo);
      ctx.note({ label: effect.label, txId, link: hashscan(network, "transaction", txId) });
      return { txId };
    },
  };

  const now: Tool<unknown, number> = {
    name: "time.now",
    kind: "read",
    description: "The current time in milliseconds since 1970. Use this, not Date.",
    input: "{}",
    output: "number",
    dry: (_a, ctx) => ctx.clock.now(),
    live: async () => Date.now(),
  };

  const wait: Tool<unknown, number> = {
    name: "time.sleep",
    kind: "read",
    description: `Wait, then return the time in milliseconds. Up to ${maxSleep} seconds per call. Dry runs skip the wait.`,
    input: "{ seconds: number }",
    output: "number",
    dry: (raw, ctx) => {
      ctx.clock.sleep(sleepMs(raw, maxSleep));
      return ctx.clock.now();
    },
    live: async (raw) => {
      await sleep(sleepMs(raw, maxSleep));
      return Date.now();
    },
  };

  return [price, candles, quote, swap, balance, send, now, wait];
}

interface PayArgs {
  to: string;
  asset: Asset;
  amount: bigint;
  memo?: string;
}

function payArgs(raw: unknown): PayArgs {
  const a = args(raw);
  if (typeof a.to !== "string" || !ACCOUNT_ID.test(a.to)) throw new Error("to must be a Hedera account id like 0.0.1234");
  return { to: a.to, asset: asset(a.asset, "asset"), amount: units(a.amount, "amount"), memo: typeof a.memo === "string" ? a.memo.slice(0, 100) : undefined };
}

function payEffect(p: PayArgs): Effect {
  return { tool: "wallet.pay", out: [{ asset: p.asset, amount: p.amount, to: p.to }], in: [], label: `pay ${fmt(p.asset, p.amount)} to ${p.to}` };
}

function sleepMs(raw: unknown, max: number): number {
  const s = Number(args(raw).seconds);
  if (!Number.isFinite(s) || s < 0) throw new Error("seconds must be a number of seconds");
  if (s > max) throw new Error(`time.sleep waits at most ${max} seconds per call`);
  return Math.round(s * 1000);
}
