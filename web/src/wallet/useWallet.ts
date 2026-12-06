import type { Address } from "viem";
import { type Connector, useConfig, useConnect, useConnection, useConnectors, useDisconnect, useSignMessage } from "wagmi";
import { getConnection } from "wagmi/actions";
import { sameAddr } from "../lib/format";

type Requester = { request: (args: { method: string; params?: unknown[] }) => Promise<unknown> };

/** MetaMask first, then whatever the browser injected. */
export function preferredConnector(connectors: readonly Connector[]): Connector | undefined {
  return (
    connectors.find((c) => c.id === "io.metamask" || /metamask/i.test(c.name)) ?? connectors.find((c) => c.id === "injected") ?? connectors[0]
  );
}

/** Wallets list every connector they announce; show each wallet once. */
export function distinctConnectors(connectors: readonly Connector[]): Connector[] {
  const announced = connectors.filter((c) => c.id !== "injected");
  return announced.length ? announced : [...connectors];
}

const isRejection = (err: unknown) => {
  const e = err as { name?: string; code?: number; cause?: { code?: number; name?: string } } | undefined;
  return e?.name === "UserRejectedRequestError" || e?.code === 4001 || e?.cause?.code === 4001 || e?.cause?.name === "UserRejectedRequestError";
};

/** Wallet errors in plain words. API errors are shown as the backend wrote them. */
export function walletMessage(err: unknown, action: "connect" | "sign"): string {
  if (isRejection(err)) return action === "connect" ? "The wallet closed before connecting." : "You declined in your wallet, so nothing was signed.";
  const e = err as { name?: string; shortMessage?: string; message?: string } | undefined;
  if (e?.name === "ProviderNotFoundError") return "No browser wallet found. Install MetaMask, then reload this page.";
  return e?.shortMessage ?? e?.message ?? String(err);
}

export function useWallet() {
  const config = useConfig();
  const connection = useConnection();
  const connectors = useConnectors();
  const connect = useConnect();
  const disconnect = useDisconnect();
  const sign = useSignMessage();

  /**
   * Connect if needed; returns the account and the connector it came from.
   * Reads the wallet's live state rather than this render's, so a connection
   * made a moment ago (in the header, or an earlier step) is reused, not
   * attempted twice.
   */
  async function ensureConnected(choice?: Connector): Promise<{ account: Address; connector: Connector }> {
    const live = getConnection(config);
    if (!choice && live.isConnected && live.address && live.connector) return { account: live.address, connector: live.connector };
    const connector = choice ?? preferredConnector(connectors);
    if (!connector) throw Object.assign(new Error("No browser wallet found."), { name: "ProviderNotFoundError" });
    try {
      const res = await connect.mutateAsync({ connector });
      const account = res.accounts[0];
      if (!account) throw new Error("The wallet connected without sharing an account.");
      return { account, connector };
    } catch (err) {
      if ((err as Error)?.name !== "ConnectorAlreadyConnectedError") throw err;
      const now = getConnection(config);
      if (now.address && now.connector) return { account: now.address, connector: now.connector };
      const [account] = await connector.getAccounts();
      if (!account) throw err;
      return { account, connector };
    }
  }

  /**
   * Ask the wallet to pick accounts again (MetaMask shows its account list),
   * then return the owner's account if it was chosen.
   */
  async function chooseAccount(connector: Connector, owner: string): Promise<Address | undefined> {
    const provider = (await connector.getProvider()) as Requester | undefined;
    if (!provider?.request) return undefined;
    try {
      await provider.request({ method: "wallet_requestPermissions", params: [{ eth_accounts: {} }] });
    } catch (err) {
      if (isRejection(err)) throw err;
    }
    const accounts = (await provider.request({ method: "eth_accounts" })) as string[];
    return accounts.find((a) => sameAddr(a, owner)) as Address | undefined;
  }

  /** EIP-191 personal_sign of the message exactly as given. */
  function signMessage(message: string, account: Address, connector: Connector): Promise<`0x${string}`> {
    return sign.mutateAsync({ message, account, connector });
  }

  return {
    address: connection.address,
    connector: connection.connector,
    isConnected: connection.isConnected,
    connectors,
    ensureConnected,
    chooseAccount,
    signMessage,
    disconnect: () => disconnect.mutate({}),
  };
}
