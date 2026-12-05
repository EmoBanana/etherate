import {
  AccountAllowanceApproveTransaction,
  ContractId,
  Hbar,
  TokenAssociateTransaction,
  TransferTransaction,
  type Client,
  type PrivateKey,
} from "@hiero-ledger/sdk";
import { assetInfo, type Network } from "../core/assets.js";
import type { Asset } from "../core/types.js";
import type { MirrorNode } from "./mirror.js";

export function tokenId(network: Network, asset: Asset): string {
  const id = assetInfo(asset).ids[network];
  if (!id) throw new Error(`${asset} has no token id on ${network}`);
  return id;
}

/** Balance from the mirror node, in smallest units. Lags consensus by a few seconds. */
export async function balanceOf(mirror: MirrorNode, network: Network, account: string, asset: Asset): Promise<bigint> {
  if (asset === "HBAR") {
    const a = await mirror.get<{ balance?: { balance?: number | string } }>(`/api/v1/accounts/${account}`);
    return BigInt(a.balance?.balance ?? 0);
  }
  const t = await mirror.get<{ tokens?: { token_id: string; balance: number | string }[] }>(`/api/v1/accounts/${account}/tokens?token.id=${tokenId(network, asset)}`);
  return BigInt(t.tokens?.[0]?.balance ?? 0);
}

export async function isAssociated(mirror: MirrorNode, network: Network, account: string, asset: Asset): Promise<boolean> {
  if (asset === "HBAR") return true;
  const t = await mirror.get<{ tokens?: unknown[] }>(`/api/v1/accounts/${account}/tokens?token.id=${tokenId(network, asset)}`);
  return (t.tokens?.length ?? 0) > 0;
}

/** Transfer HBAR or a token. Returns the transaction id. */
export async function pay(client: Client, network: Network, from: string, to: string, asset: Asset, amount: bigint, memo?: string): Promise<string> {
  const tx = new TransferTransaction();
  if (asset === "HBAR") {
    tx.addHbarTransfer(from, Hbar.fromTinybars((-amount).toString())).addHbarTransfer(to, Hbar.fromTinybars(amount.toString()));
  } else {
    const id = tokenId(network, asset);
    tx.addTokenTransfer(id, from, -amount).addTokenTransfer(id, to, amount);
  }
  if (memo) tx.setTransactionMemo(memo.slice(0, 100));
  const resp = await tx.execute(client);
  await resp.getReceipt(client);
  return resp.transactionId.toString();
}

/** Associate tokens with an account. `signer` is the account's own key when it is not the operator. */
export async function associate(client: Client, account: string, tokenIds: string[], signer?: PrivateKey): Promise<string> {
  const tx = new TokenAssociateTransaction().setAccountId(account).setTokenIds(tokenIds).freezeWith(client);
  const signed = signer ? await tx.sign(signer) : tx;
  const resp = await signed.execute(client);
  await resp.getReceipt(client);
  return resp.transactionId.toString();
}

/** Let a contract (such as the DEX router) pull up to `amount` of a token from the owner. */
export async function approveToken(client: Client, network: Network, owner: string, spenderContract: string, asset: Asset, amount: bigint): Promise<string> {
  const tx = new AccountAllowanceApproveTransaction().approveTokenAllowance(tokenId(network, asset), owner, ContractId.fromString(spenderContract), amount);
  const resp = await tx.execute(client);
  await resp.getReceipt(client);
  return resp.transactionId.toString();
}
