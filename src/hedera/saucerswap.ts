import { decodeFunctionResult, encodeFunctionData, encodePacked, parseAbi } from "viem";
import { assetInfo, type Network } from "../core/assets.js";
import type { Asset } from "../core/types.js";
import { entityToEvm } from "./ids.js";
import type { MirrorNode } from "./mirror.js";

/** SaucerSwap V2 deployments, from docs.saucerswap.finance/developers/contracts. */
export const SAUCERSWAP: Record<Network, { router: string; quoter: string; factory?: string; whbar: string }> = {
  "hedera:testnet": { router: "0.0.1414040", quoter: "0.0.1390002", factory: "0.0.1197038", whbar: "0.0.15058" },
  "hedera:mainnet": { router: "0.0.3949434", quoter: "0.0.3949424", whbar: "0.0.1456986" },
};

/** V2 fee tiers in hundredths of a basis point (500 = 0.05%). */
export const FEE_TIERS = [500, 1500, 3000, 10000] as const;

export const QUOTER_ABI = parseAbi([
  "function quoteExactInput(bytes path, uint256 amountIn) returns (uint256 amountOut, uint160[] sqrtPriceX96AfterList, uint32[] initializedTicksCrossedList, uint256 gasEstimate)",
]);

export const ROUTER_ABI = parseAbi([
  "struct ExactInputParams { bytes path; address recipient; uint256 deadline; uint256 amountIn; uint256 amountOutMinimum; }",
  "function exactInput(ExactInputParams params) payable returns (uint256 amountOut)",
  "function refundETH() payable",
  "function unwrapWHBAR(uint256 amountMinimum, address recipient) payable",
  "function multicall(bytes[] data) payable returns (bytes[] results)",
]);

export const FACTORY_ABI = parseAbi(["function getPool(address tokenA, address tokenB, uint24 fee) view returns (address pool)"]);

/** The token id SaucerSwap routes through for an asset: HBAR goes through WHBAR. */
export function routeToken(network: Network, asset: Asset): string {
  if (asset === "HBAR") return SAUCERSWAP[network].whbar;
  const id = assetInfo(asset).ids[network];
  if (!id) throw new Error(`${asset} has no token id on ${network}`);
  return id;
}

/** Path bytes: token (20 bytes), fee (3 bytes), token. */
export function encodePath(network: Network, sell: Asset, buy: Asset, fee: number): `0x${string}` {
  return encodePacked(["address", "uint24", "address"], [entityToEvm(routeToken(network, sell)), fee, entityToEvm(routeToken(network, buy))]);
}

export interface SwapQuote {
  sell: Asset;
  buy: Asset;
  sellAmount: bigint;
  buyAmount: bigint;
  fee: number;
}

/**
 * Best output across fee tiers, simulated on the mirror node (free). QuoterV2
 * first; where it cannot quote (on testnet it is not associated with every
 * token), the swap itself is simulated from `from`, an account that could
 * make it. That simulation is exact: fees, depth and tick crossings included.
 */
export async function quoteExactInput(
  mirror: MirrorNode,
  network: Network,
  args: { sell: Asset; buy: Asset; sellAmount: bigint; fees?: readonly number[]; from?: `0x${string}` },
): Promise<SwapQuote> {
  const fees = args.fees ?? FEE_TIERS;
  const quoter = entityToEvm(SAUCERSWAP[network].quoter);
  const viaQuoter = async (fee: number) => {
    const data = encodeFunctionData({ abi: QUOTER_ABI, functionName: "quoteExactInput", args: [encodePath(network, args.sell, args.buy, fee), args.sellAmount] });
    const [amountOut] = decodeFunctionResult({ abi: QUOTER_ABI, functionName: "quoteExactInput", data: await mirror.call(quoter, data) });
    return amountOut;
  };
  const viaSwap = async (fee: number) => {
    const from = args.from!;
    const { data, value } = swapCalldata(network, { ...args, minBuyAmount: 1n, fee, recipient: from, deadline: BigInt(Math.floor(Date.now() / 1000) + 600) });
    const raw = await mirror.call(entityToEvm(SAUCERSWAP[network].router), data, { from, value });
    const out = decodeSwapOutput(raw, args.sell, args.buy);
    if (out === null) throw new Error("unreadable simulation result");
    return out;
  };
  const attempt = async (q: (fee: number) => Promise<bigint>) =>
    (
      await Promise.all(
        fees.map(async (fee) => {
          try {
            return { fee, out: await q(fee) };
          } catch {
            return null;
          }
        }),
      )
    )
      .filter((r): r is { fee: number; out: bigint } => r !== null && r.out > 0n)
      .sort((a, b) => (b.out > a.out ? 1 : -1))[0];
  let best = await attempt(viaQuoter);
  if (!best && args.from) best = await attempt(viaSwap);
  if (!best) throw new Error(`no SaucerSwap pool quotes ${args.sell} to ${args.buy} on ${network}`);
  return { sell: args.sell, buy: args.buy, sellAmount: args.sellAmount, buyAmount: best.out, fee: best.fee };
}

/** The amount out from the router's return data: multicall wraps exactInput when HBAR is on either side. */
export function decodeSwapOutput(hex: `0x${string}`, sell: Asset, buy: Asset): bigint | null {
  try {
    if (sell === "HBAR" || buy === "HBAR") {
      const results = decodeFunctionResult({ abi: ROUTER_ABI, functionName: "multicall", data: hex });
      return decodeFunctionResult({ abi: ROUTER_ABI, functionName: "exactInput", data: results[0]! });
    }
    return decodeFunctionResult({ abi: ROUTER_ABI, functionName: "exactInput", data: hex });
  } catch {
    return null;
  }
}

/**
 * Calldata for a swap through the V2 router. Selling HBAR sends it as value
 * and refunds the rest; buying HBAR routes WHBAR to the router and unwraps it
 * to the recipient, as SaucerSwap's docs describe.
 */
export function swapCalldata(
  network: Network,
  args: { sell: Asset; buy: Asset; sellAmount: bigint; minBuyAmount: bigint; fee: number; recipient: `0x${string}`; deadline: bigint },
): { data: `0x${string}`; value: bigint } {
  const path = encodePath(network, args.sell, args.buy, args.fee);
  const router = entityToEvm(SAUCERSWAP[network].router);
  if (args.buy === "HBAR") {
    const swap = encodeFunctionData({ abi: ROUTER_ABI, functionName: "exactInput", args: [{ path, recipient: router, deadline: args.deadline, amountIn: args.sellAmount, amountOutMinimum: args.minBuyAmount }] });
    const unwrap = encodeFunctionData({ abi: ROUTER_ABI, functionName: "unwrapWHBAR", args: [args.minBuyAmount, args.recipient] });
    return { data: encodeFunctionData({ abi: ROUTER_ABI, functionName: "multicall", args: [[swap, unwrap]] }), value: 0n };
  }
  const swap = encodeFunctionData({ abi: ROUTER_ABI, functionName: "exactInput", args: [{ path, recipient: args.recipient, deadline: args.deadline, amountIn: args.sellAmount, amountOutMinimum: args.minBuyAmount }] });
  if (args.sell === "HBAR") {
    const refund = encodeFunctionData({ abi: ROUTER_ABI, functionName: "refundETH" });
    return { data: encodeFunctionData({ abi: ROUTER_ABI, functionName: "multicall", args: [[swap, refund]] }), value: args.sellAmount };
  }
  return { data: swap, value: 0n };
}

