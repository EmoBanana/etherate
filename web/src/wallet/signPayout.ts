import type { PreparedPayoutView } from "../api/types";
import { sameAddr, shortAddr } from "../lib/format";
import type { useWallet } from "./useWallet";

type Requester = { request: (args: { method: string; params?: unknown[] }) => Promise<unknown> };
type Wallet = ReturnType<typeof useWallet>;

const code = (err: unknown) => (err as { code?: number; cause?: { code?: number } })?.code ?? (err as { cause?: { code?: number } })?.cause?.code;

/** Put the wallet on the treasury's network, adding it first if the wallet doesn't know it. */
async function switchTo(provider: Requester, chain: PreparedPayoutView["chain"]) {
  const chainId = `0x${chain.id.toString(16)}`;
  try {
    await provider.request({ method: "wallet_switchEthereumChain", params: [{ chainId }] });
  } catch (err) {
    if (code(err) !== 4902 && !/unrecognized chain|not been added/i.test(String((err as Error)?.message))) throw err;
    await provider.request({
      method: "wallet_addEthereumChain",
      params: [{ chainId, chainName: chain.name, rpcUrls: [chain.rpcUrl], nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 }, ...(chain.explorer ? { blockExplorerUrls: [chain.explorer] } : {}) }],
    });
  }
}

/**
 * The owner signs one payout in their own wallet: EIP-712 typed data
 * (eth_signTypedData_v4), exactly as the server prepared it. The wallet shows
 * what it signs; the agent can only send it on, and the account checks it.
 */
export async function signPayout(wallet: Wallet, p: PreparedPayoutView, opts: { anyWallet?: boolean } = {}): Promise<`0x${string}`> {
  let account: `0x${string}`;
  let connector: Awaited<ReturnType<Wallet["ensureConnected"]>>["connector"];
  try {
    ({ account, connector } = await wallet.ensureConnected());
  } catch (err) {
    // Connected a moment ago, before this render caught up: use that connection.
    if ((err as Error)?.name !== "ConnectorAlreadyConnectedError" || !wallet.connector) throw err;
    connector = wallet.connector;
    const accounts = (await ((await connector.getProvider()) as Requester).request({ method: "eth_accounts" })) as `0x${string}`[];
    if (!accounts[0]) throw err;
    account = accounts[0];
  }
  if (!opts.anyWallet && !sameAddr(account, p.signer)) {
    const chosen = await wallet.chooseAccount(connector, p.signer);
    if (!chosen) throw new Error(`Connect the treasury owner (${shortAddr(p.signer)}) in your wallet.`);
    account = chosen;
  }
  const provider = (await connector.getProvider()) as Requester | undefined;
  if (!provider?.request) throw new Error("This wallet can't sign typed data.");
  // Wallets check that typed data is for the network they're on.
  await switchTo(provider, p.chain);
  return (await provider.request({ method: "eth_signTypedData_v4", params: [account, JSON.stringify(p.typedData)] })) as `0x${string}`;
}
