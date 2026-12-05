/**
 * Which SaucerSwap pools can the agent trade, and how deep are they?
 *   npm run pools              HBAR/USDC and HBAR/SAUCE
 *   npm run pools -- 0.0.1234  also HBAR against that token id
 */
import { decodeFunctionResult, encodeFunctionData, parseAbi } from "viem";
import { loadConfig } from "../src/config.js";
import { assetInfo, formatAmount, registerAsset, toUnits } from "../src/core/assets.js";
import { entityToEvm, hashscan } from "../src/hedera/ids.js";
import { MirrorNode } from "../src/hedera/mirror.js";
import { FACTORY_ABI, FEE_TIERS, quoteExactInput, SAUCERSWAP } from "../src/hedera/saucerswap.js";

const POOL_ABI = parseAbi(["function liquidity() view returns (uint128)", "function slot0() view returns (uint160 sqrtPriceX96, int24 tick, uint16, uint16, uint16, uint8, bool)"]);
const cfg = loadConfig();
const network = cfg.network;
const mirror = MirrorNode.for(network);
const ss = SAUCERSWAP[network];
const from = cfg.operator ? await mirror.evmAddress(cfg.operator.accountId).catch(() => undefined) : undefined;

const extra = process.argv.slice(2).filter((a) => /^\d+\.\d+\.\d+$/.test(a));
const assets = ["USDC", "SAUCE"];
for (const id of extra) {
  const t = await mirror.get<{ symbol: string; decimals: string }>(`/api/v1/tokens/${id}`);
  const symbol = `${t.symbol}`.toUpperCase().replace(/[^A-Z0-9]/g, "") || id;
  registerAsset({ symbol, decimals: Number(t.decimals), ids: { [network]: id } });
  assets.push(symbol);
}

console.log(`SaucerSwap V2 on ${network}: router ${ss.router}, quoter ${ss.quoter}${ss.factory ? `, factory ${ss.factory}` : ""}`);
console.log(from ? `Quotes are simulated as swaps from your account (${from}) where the quoter cannot quote.\n` : "Set HEDERA_ACCOUNT_ID to simulate swaps where the quoter cannot quote.\n");

for (const asset of assets) {
  console.log(`HBAR/${asset}`);
  if (ss.factory) {
    for (const fee of FEE_TIERS) {
      try {
        const data = encodeFunctionData({ abi: FACTORY_ABI, functionName: "getPool", args: [entityToEvm(ss.whbar), entityToEvm(assetInfo(asset).ids[network]!), fee] });
        const pool = decodeFunctionResult({ abi: FACTORY_ABI, functionName: "getPool", data: await mirror.call(entityToEvm(ss.factory), data) });
        if (/^0x0{40}$/i.test(pool)) continue;
        const liq = decodeFunctionResult({ abi: POOL_ABI, functionName: "liquidity", data: await mirror.call(pool, encodeFunctionData({ abi: POOL_ABI, functionName: "liquidity" })) });
        const acct = await mirror.get<{ account: string; balance: { tokens: { token_id: string; balance: number }[] } }>(`/api/v1/accounts/${pool}`);
        const held = acct.balance.tokens.map((t) => `${t.balance} of ${t.token_id}`).join(", ");
        console.log(`  fee ${fee / 10_000}%: pool ${acct.account} (${pool}), liquidity ${liq}, holds ${held}  ${hashscan(network, "contract", acct.account)}`);
      } catch (err) {
        console.log(`  fee ${fee / 10_000}%: could not read (${(err as Error).message})`);
      }
    }
  }
  for (const size of ["1", "10", "50"]) {
    try {
      const q = await quoteExactInput(mirror, network, { sell: "HBAR", buy: asset, sellAmount: toUnits("HBAR", size), from });
      const per = Number(q.buyAmount) / Number(toUnits(asset, "1")) / Number(size);
      console.log(`  ${size} HBAR -> ${formatAmount(asset, q.buyAmount)} (${per.toPrecision(4)} ${asset}/HBAR, fee tier ${q.fee / 10_000}%)`);
    } catch (err) {
      console.log(`  ${size} HBAR -> no quote (${(err as Error).message})`);
    }
  }
  console.log("");
}

if (network === "hedera:testnet") {
  try {
    const res = await fetch("https://test-api.saucerswap.finance/v2/pools");
    const pools = (await res.json()) as { contractId: string; fee: number; tokenA: { id: string; symbol: string; decimals: number }; tokenB: { id: string; symbol: string; decimals: number }; amountA: string; amountB: string }[];
    const whbar = pools.filter((p) => p.tokenA.id === ss.whbar || p.tokenB.id === ss.whbar);
    console.log(`Other testnet pools with HBAR (from SaucerSwap's API):`);
    for (const p of whbar) {
      const a = Number(p.amountA) / 10 ** p.tokenA.decimals;
      const b = Number(p.amountB) / 10 ** p.tokenB.decimals;
      console.log(`  ${p.tokenA.symbol}/${p.tokenB.symbol} (${p.tokenA.id}/${p.tokenB.id}) fee ${p.fee / 10_000}%: ${a.toFixed(2)} / ${b.toFixed(2)}  pool ${p.contractId}`);
    }
  } catch {
    /* optional */
  }
}
