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

/** Best output across fee tiers, from QuoterV2 simulated on the mirror node (free). */
export async function quoteExactInput(
  mirror: MirrorNode,
  network: Network,
  args: { sell: Asset; buy: Asset; sellAmount: bigint; fees?: readonly number[] },
): Promise<SwapQuote> {
  const quoter = entityToEvm(SAUCERSWAP[network].quoter);
  const results = await Promise.all(
    (args.fees ?? FEE_TIERS).map(async (fee) => {
      try {
        const data = encodeFunctionData({ abi: QUOTER_ABI, functionName: "quoteExactInput", args: [encodePath(network, args.sell, args.buy, fee), args.sellAmount] });
        const raw = await mirror.call(quoter, data);
        const [amountOut] = decodeFunctionResult({ abi: QUOTER_ABI, functionName: "quoteExactInput", data: raw });
        return { fee, out: amountOut };
      } catch {
        return null;
      }
    }),
  );
  const best = results.filter((r): r is { fee: number; out: bigint } => r !== null && r.out > 0n).sort((a, b) => (b.out > a.out ? 1 : -1))[0];
  if (!best) throw new Error(`no SaucerSwap pool quotes ${args.sell} to ${args.buy} on ${network}`);
  return { sell: args.sell, buy: args.buy, sellAmount: args.sellAmount, buyAmount: best.out, fee: best.fee };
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

