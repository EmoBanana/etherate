import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { randomUUID } from "node:crypto";
import { erc20Abi, formatUnits, isAddress, isHex, recoverTypedDataAddress, type Address, type Hex } from "viem";
import type { PayoutView, PreparedPayoutView, TreasuryView } from "../api/types.js";
import { readState, STATE_DIR } from "../config.js";
import type { TransferOutcome } from "./treasury.js";

/**
 * Etherate's treasury in the app: a Bloxchain account whose rule mirrors the
 * card. The owner signs each payout, the agent can only carry out what was
 * signed, and the account itself refuses everything else. Its payouts, allowed
 * or refused, are kept here and written to the Hedera audit trail.
 */

/** signed: the owner signed it. agent: the agent alone. token: a token outside the policy. */
export type PayoutKind = "signed" | "agent" | "token";

export const PAYOUT_KINDS: PayoutKind[] = ["signed", "agent", "token"];

const EXPECTED: Record<PayoutKind, PayoutView["expected"]> = { signed: "allowed", agent: "refused", token: "refused" };

export const TREASURY_POLICY = [
  "Pays out in one token only, by transfer to an address.",
  "Every payout needs the owner's signature.",
  "The agent can only carry out payouts the owner signed, and pays their gas.",
  "Any other token or contract call is refused by the account itself.",
];

export const DEFAULT_TOKEN = "0x036CbD53842c5426634e7929541eC2318f3dCF7e" as Address; // USDC on Base Sepolia
export const DEFAULT_OTHER_TOKEN = "0x4200000000000000000000000000000000000006" as Address; // WETH on Base Sepolia

export const PAYOUTS_FILE = join(STATE_DIR, "blox-payouts.json");

/** What the treasury service needs from the chain: the real Bloxchain account, or a stand-in. */
export interface TreasuryBackend {
  network: string;
  chainId: number;
  /** For a wallet to switch to the right network before signing. */
  chain: { id: number; name: string; rpcUrl: string; explorer?: string };
  paper?: boolean;
  owner: Address;
  agent: Address;
  /** The server holds the owner's key. Otherwise the owner signs each payout in their own wallet. */
  ownerKeyHere: boolean;
  /** The Bloxchain account, once provisioned. */
  account(): Address | undefined;
  token: Address;
  otherToken: Address;
  payee: Address;
  explorer(kind: "tx" | "address", value: string): string | undefined;
  tokenInfo(token: Address, holder: Address): Promise<{ symbol: string; decimals: number; balance: bigint }>;
  transfer(args: { token: Address; to: Address; amount: bigint; signer: "owner" | "agent"; label: string }): Promise<TransferOutcome>;
  /** An owner payout for a wallet to sign: an opaque unsigned request, and its EIP-712 payload. */
  prepare(args: { token: Address; to: Address; amount: bigint }): Promise<{ unsigned: unknown; typedData: unknown }>;
  executeSigned(unsigned: unknown, signature: Hex, label: string): Promise<TransferOutcome>;
}

export class TreasuryError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;

/** Typed data for the browser: bigints become decimal strings, which wallets accept for uint fields. */
const jsonSafe = (x: unknown): unknown =>
  typeof x === "bigint" ? x.toString() : Array.isArray(x) ? x.map(jsonSafe) : x && typeof x === "object" ? Object.fromEntries(Object.entries(x).map(([k, v]) => [k, jsonSafe(v)])) : x;

/** How long a prepared payout waits for the owner's signature. */
const SIGN_WINDOW_MS = 10 * 60_000;

/** Append payouts to the history file (newest last on disk), keeping the last 100. */
export function recordPayouts(records: PayoutView[], file = PAYOUTS_FILE): void {
  const all = [...readPayouts(file).reverse(), ...records].slice(-100);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(all, null, 2) + "\n");
}

/** Newest first. */
export function readPayouts(file = PAYOUTS_FILE): PayoutView[] {
  try {
    const list = JSON.parse(readFileSync(file, "utf8")) as PayoutView[];
    return Array.isArray(list) ? [...list].reverse() : [];
  } catch {
    return [];
  }
}

export function payoutView(kind: PayoutKind, o: TransferOutcome, at = new Date().toISOString()): PayoutView {
  return {
    at,
    kind,
    expected: EXPECTED[kind],
    ok: o.ok,
    label: o.label,
    ...(o.reason ? { reason: o.reason } : {}),
    ...(o.detail ? { detail: o.detail.length > 240 ? `${o.detail.slice(0, 237)}…` : o.detail } : {}),
    ...(o.hash ? { txHash: o.hash } : {}),
    ...(o.link ? { link: o.link } : {}),
  };
}

export class TreasuryService {
  private queue: Promise<unknown> = Promise.resolve();
  private pending = new Map<string, { kind: PayoutKind; unsigned: unknown; label: string; expires: number }>();

  constructor(
    private b: TreasuryBackend,
    private opts: { file?: string; audit?: { append(type: string, data: Record<string, unknown>): Promise<unknown> } } = {},
  ) {}

  history(): PayoutView[] {
    return readPayouts(this.opts.file);
  }

  async view(): Promise<TreasuryView> {
    const b = this.b;
    const account = b.account();
    const base: TreasuryView = {
      configured: true,
      ...(b.paper ? { paper: true } : {}),
      network: b.network,
      chainId: b.chainId,
      chain: b.chain,
      owner: b.owner,
      agent: b.agent,
      ownerSigns: b.ownerKeyHere ? "server" : "wallet",
      policy: TREASURY_POLICY,
      payouts: this.history(),
    };
    if (!account) return { ...base, setup: "The account isn't created yet: run npm run blox -- provision." };
    const accountLink = b.explorer("address", account);
    const accountView = { address: account, ...(accountLink ? { link: accountLink } : {}) };
    try {
      const t = await b.tokenInfo(b.token, account);
      const tokenLink = b.explorer("address", b.token);
      return {
        ...base,
        account: accountView,
        token: { address: b.token, symbol: t.symbol, ...(tokenLink ? { link: tokenLink } : {}) },
        balance: `${formatUnits(t.balance, t.decimals)} ${t.symbol}`,
        ...(t.balance === 0n ? { setup: `Send some test ${t.symbol} on ${b.network} to ${account} to try a payout.` } : {}),
      };
    } catch (err) {
      return { ...base, account: accountView, error: `Couldn't read the account's balance: ${err instanceof Error ? err.message : String(err)}` };
    }
  }

  /** What a payout of this kind sends, and how it's described. */
  private async plan(kind: PayoutKind) {
    const b = this.b;
    if (!PAYOUT_KINDS.includes(kind)) throw new TreasuryError(400, `kind must be one of ${PAYOUT_KINDS.join(", ")}`);
    const account = b.account();
    if (!account) throw new TreasuryError(409, "The treasury account isn't created yet: run npm run blox -- provision.");
    const t = await b.tokenInfo(b.token, account);
    if (kind !== "token" && t.balance === 0n) throw new TreasuryError(409, `The treasury holds no ${t.symbol} yet: send some test ${t.symbol} on ${b.network} to ${account} first.`);
    const unit = 10n ** BigInt(Math.max(0, t.decimals - 2)); // 0.01 of the token
    const amount = t.balance < unit ? t.balance : unit;
    const shown = `${formatUnits(amount, t.decimals)} ${t.symbol}`;
    if (kind === "signed") return { account, token: b.token, to: b.payee, amount, signer: "owner" as const, label: `Owner-signed payout of ${shown} to ${short(b.payee)}` };
    if (kind === "agent") return { account, token: b.token, to: b.payee, amount, signer: "agent" as const, label: `The agent paying ${shown} without the owner's signature` };
    return { account, token: b.otherToken, to: b.payee, amount: 1n, signer: "owner" as const, label: `An owner-signed transfer of a token outside the rule (${short(b.otherToken)})` };
  }

  /**
   * A payout signed on this server: the agent's own attempt (always refused), or
   * an owner payout when the server holds the owner's test key. One at a time.
   */
  payout(kind: PayoutKind): Promise<PayoutView> {
    return this.serial(async () => {
      const p = await this.plan(kind);
      if (p.signer === "owner" && !this.b.ownerKeyHere) throw new TreasuryError(409, "This payout needs the owner's signature: sign it in the owner's wallet.");
      return this.finish(kind, p.account, () => this.b.transfer({ token: p.token, to: p.to, amount: p.amount, signer: p.signer, label: p.label }));
    });
  }

  /** An owner payout for the owner's wallet to sign. Execute it with the signature within ten minutes. */
  async prepare(kind: PayoutKind): Promise<PreparedPayoutView> {
    if (kind === "agent") throw new TreasuryError(400, "The agent's own attempt is signed on the server: send it without preparing.");
    const p = await this.plan(kind);
    let prepared: { unsigned: unknown; typedData: unknown };
    try {
      prepared = await this.b.prepare({ token: p.token, to: p.to, amount: p.amount });
    } catch (err) {
      throw new TreasuryError(502, `Couldn't prepare the payout: ${err instanceof Error ? err.message : String(err)}`);
    }
    const now = Date.now();
    for (const [id, x] of this.pending) if (x.expires < now) this.pending.delete(id);
    const id = randomUUID();
    this.pending.set(id, { kind, unsigned: prepared.unsigned, label: p.label, expires: now + SIGN_WINDOW_MS });
    return {
      id,
      kind: kind as PreparedPayoutView["kind"],
      label: p.label,
      signer: this.b.owner,
      chain: this.b.chain,
      typedData: jsonSafe(prepared.typedData) as PreparedPayoutView["typedData"],
      expiresAt: new Date(now + SIGN_WINDOW_MS).toISOString(),
    };
  }

  /** Send a prepared payout with the owner's wallet signature. The account decides. */
  execute(id: string, signature: string): Promise<PayoutView> {
    return this.serial(async () => {
      const x = this.pending.get(id);
      if (!x || x.expires < Date.now()) throw new TreasuryError(404, "That payout expired or was already sent. Start it again.");
      if (!isHex(signature)) throw new TreasuryError(400, "signature must be a 0x hex string");
      this.pending.delete(id);
      const account = this.b.account()!;
      return this.finish(x.kind, account, () => this.b.executeSigned(x.unsigned, signature, x.label));
    });
  }

  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn);
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async finish(kind: PayoutKind, account: Address, send: () => Promise<TransferOutcome>): Promise<PayoutView> {
    let outcome: TransferOutcome;
    try {
      outcome = await send();
    } catch (err) {
      // Nothing was sent (no gas, no network, a bad signature): say so rather than record a refusal.
      throw new TreasuryError(502, `The payout couldn't be sent: ${err instanceof Error ? err.message : String(err)}`);
    }
    const view = payoutView(kind, outcome);
    recordPayouts([view], this.opts.file);
    await this.opts.audit
      ?.append("blox.payout", { chain: this.b.network, account, kind, ok: view.ok, label: view.label, reason: view.reason, txHash: view.txHash, link: view.link })
      .catch(() => undefined);
    return view;
  }
}

const keyFrom = (v: string | undefined): Hex | undefined => {
  const s = (v ?? "").trim();
  if (!/^(0x)?[0-9a-fA-F]{64}$/.test(s)) return undefined;
  return (s.startsWith("0x") ? s : `0x${s}`) as Hex;
};
const addrFrom = (v: string | undefined, fallback: Address): Address => {
  const s = (v ?? "").trim();
  return isAddress(s) ? (s as Address) : fallback;
};

/**
 * The real Bloxchain account from BLOX_* settings, or undefined when they aren't
 * set. The account address is read again each time, so provisioning while the
 * server runs is picked up.
 */
export async function bloxBackend(env: NodeJS.ProcessEnv = process.env): Promise<TreasuryBackend | undefined> {
  const ownerKey = keyFrom(env.BLOX_OWNER_KEY);
  const agentKey = keyFrom(env.BLOX_AGENT_KEY);
  if (!agentKey) return undefined;
  const chain = env.BLOX_CHAIN || "base-sepolia";
  const rpcUrl = env.BLOX_RPC_URL || "https://sepolia.base.org";
  const account = (): Address | undefined => {
    if (isAddress(env.BLOX_ACCOUNT ?? "")) return env.BLOX_ACCOUNT as Address;
    const s = readState();
    return s.blox?.chain === chain && isAddress(s.blox.account ?? "") ? (s.blox.account as Address) : undefined;
  };
  // After provisioning, the owner's key can leave the server: the owner then signs in their wallet.
  const state = readState();
  let ownerAddress = isAddress(env.BLOX_OWNER_ADDRESS ?? "") ? (env.BLOX_OWNER_ADDRESS as Address) : state.blox?.chain === chain && isAddress(state.blox.owner ?? "") ? (state.blox.owner as Address) : undefined;
  if (!ownerKey && !ownerAddress && account()) ownerAddress = await ownerOnChain(rpcUrl, account()!);
  if (!ownerKey && !ownerAddress) return undefined;
  const { BloxTreasury } = await import("./treasury.js");
  const token = addrFrom(env.BLOX_TOKEN, DEFAULT_TOKEN);
  const t = new BloxTreasury({ chain, rpcUrl, ownerKey, ownerAddress, broadcasterKey: agentKey, token });
  const explorer = (t.network.explorer ?? "").replace(/\/$/, "") || undefined;
  return {
    network: t.network.network,
    chainId: t.network.chainId,
    chain: { id: t.network.chainId, name: t.chain.name, rpcUrl, ...(explorer ? { explorer } : {}) },
    owner: t.owner,
    agent: t.broadcaster,
    ownerKeyHere: t.holdsOwnerKey,
    account,
    token,
    otherToken: addrFrom(env.BLOX_OTHER_TOKEN, DEFAULT_OTHER_TOKEN),
    payee: addrFrom(env.BLOX_PAYEE, t.owner),
    explorer: (kind, value) => t.explorer(kind, value),
    tokenInfo: async (tok, holder) => {
      const [balance, decimals, symbol] = await Promise.all([
        t.client.readContract({ address: tok, abi: erc20Abi, functionName: "balanceOf", args: [holder] }),
        t.client.readContract({ address: tok, abi: erc20Abi, functionName: "decimals" }),
        t.client.readContract({ address: tok, abi: erc20Abi, functionName: "symbol" }),
      ]);
      return { balance, decimals, symbol };
    },
    transfer: (args) => {
      t.account = account();
      return t.transfer(args);
    },
    prepare: (args) => {
      t.account = account();
      return t.prepareTransfer({ ...args, signer: t.owner });
    },
    executeSigned: (unsigned, signature, label) => {
      t.account = account();
      return t.executeSigned(unsigned as Parameters<typeof t.executeSigned>[0], signature, label);
    },
  };
}

/** The account's owner, read from the account itself. */
async function ownerOnChain(rpcUrl: string, account: Address): Promise<Address | undefined> {
  try {
    const [{ inspectAccount }, { createPublicClient, http }] = await Promise.all([import("@bloxchain/sdk"), import("viem")]);
    const inspection = await inspectAccount(createPublicClient({ transport: http(rpcUrl) }) as never, account);
    const owner = inspection.checks?.owner;
    return owner && isAddress(owner) ? (owner as Address) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Paper mode: the same rule, decided here, with nothing sent to any chain. The
 * owner still signs in a wallet (any wallet, as with the card in paper mode).
 */
export function paperBackend(): TreasuryBackend {
  let balance = 5_000_000n; // 5 USDC
  let nonce = 0;
  const owner = "0x0000000000000000000000000000000000000a11" as Address;
  const account = "0x00000000000000000000000000000000000b10c5" as Address;
  return {
    network: "base-sepolia",
    chainId: 84532,
    chain: { id: 84532, name: "Base Sepolia", rpcUrl: "https://sepolia.base.org", explorer: "https://sepolia.basescan.org" },
    paper: true,
    owner,
    agent: "0x0000000000000000000000000000000000000a9e" as Address,
    ownerKeyHere: false,
    account: () => account,
    token: DEFAULT_TOKEN,
    otherToken: DEFAULT_OTHER_TOKEN,
    payee: owner,
    explorer: () => undefined,
    tokenInfo: async (tok) => (tok === DEFAULT_TOKEN ? { symbol: "USDC", decimals: 6, balance } : { symbol: "WETH", decimals: 18, balance: 0n }),
    transfer: async (a) => ({ ok: false, label: a.label, reason: "SignerNotAuthorized", detail: "paper: nothing was sent" }),
    prepare: async (a) => {
      const typedData = {
        domain: { name: "Etherate paper treasury", version: "1", chainId: 84532, verifyingContract: account },
        types: {
          EIP712Domain: [
            { name: "name", type: "string" },
            { name: "version", type: "string" },
            { name: "chainId", type: "uint256" },
            { name: "verifyingContract", type: "address" },
          ],
          Payout: [
            { name: "token", type: "address" },
            { name: "to", type: "address" },
            { name: "amount", type: "uint256" },
            { name: "nonce", type: "uint256" },
          ],
        },
        primaryType: "Payout",
        message: { token: a.token, to: a.to, amount: a.amount, nonce: BigInt(++nonce) },
      };
      return { unsigned: { ...a, typedData }, typedData };
    },
    executeSigned: async (unsigned, signature, label) => {
      const u = unsigned as { token: Address; amount: bigint; typedData: Parameters<typeof recoverTypedDataAddress>[0] };
      await recoverTypedDataAddress({ ...u.typedData, signature }); // throws on a malformed signature
      if (u.token !== DEFAULT_TOKEN) return { ok: false, label, reason: "TargetNotWhitelisted", detail: "paper: nothing was sent" };
      balance -= u.amount;
      return { ok: true, label, detail: "paper: nothing was sent" };
    },
  };
}

/** The treasury the API shows, if any: paper, real from BLOX_* settings, or none. */
export async function treasuryFromEnv(opts: { paper?: boolean; audit?: TreasuryServiceAudit; env?: NodeJS.ProcessEnv; file?: string } = {}): Promise<TreasuryService | undefined> {
  const backend = opts.paper ? paperBackend() : await bloxBackend(opts.env);
  if (!backend) return undefined;
  const file = opts.file ?? (opts.paper ? join(STATE_DIR, "paper-blox-payouts.json") : PAYOUTS_FILE);
  return new TreasuryService(backend, { file, audit: opts.audit });
}

type TreasuryServiceAudit = { append(type: string, data: Record<string, unknown>): Promise<unknown> };

/** For the API when nothing is set up. */
export function unconfiguredView(): TreasuryView {
  return {
    configured: false,
    setup: "Set BLOX_OWNER_KEY and BLOX_AGENT_KEY in .env (testnet keys only), give both a little Base Sepolia ETH, then run npm run blox -- provision.",
    policy: TREASURY_POLICY,
    payouts: existsSync(PAYOUTS_FILE) ? readPayouts() : [],
  };
}
