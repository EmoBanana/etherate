import { TokenId, TransferTransaction, Hbar, type Client, type PrivateKey } from "@hiero-ledger/sdk";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { assetInfo, type Network } from "../core/assets.js";
import { decode, encode } from "../core/codec.js";
import type { Asset } from "../core/types.js";
import type { TrackRecord } from "./track.js";

/** A seller's fee, paid into escrow during a job. */
export interface Deposit {
  seller: string;
  /** Who earns it: the seller's own account. */
  beneficiary: string;
  asset: Asset;
  amount: bigint;
  /** The x402 settlement that moved it into escrow. */
  txId?: string;
  measurable: boolean;
  /** Track record entry, for measurable answers. */
  record?: string;
  /** Jury work check, for the others. */
  verdict?: "pass" | "fail" | "split" | "insufficient";
}

export interface Payout {
  seller: string;
  to: string;
  asset: Asset;
  amount: bigint;
  /** 0 to 1. */
  quality: number;
  why: string;
}

export interface SettlementPlan {
  payouts: Payout[];
  /** Etherate's cut of what sellers earned, to the treasury. */
  fee: Record<Asset, bigint>;
  /** What the sellers did not earn, back to the agent. */
  refund: Record<Asset, bigint>;
  total: Record<Asset, bigint>;
}

export interface Settlement {
  job: string;
  status: "waiting" | "settled" | "failed";
  createdAt: number;
  /** Earliest time every answer can be judged. */
  settleAfter: number;
  escrow: string;
  agent: string;
  treasury?: string;
  feeBps: number;
  deposits: Deposit[];
  plan?: SettlementPlan;
  txId?: string;
  settledAt?: number;
  error?: string;
}

const GRACE_MS = 2 * 3_600_000;

/** How well a paid answer did, or null while it cannot be judged yet. */
export function quality(d: Deposit, track: TrackRecord | undefined, now = Date.now()): { q: number | null; why: string } {
  if (d.measurable && d.record && track) {
    const r = track.get(d.record);
    if (r?.score !== undefined) return { q: r.score, why: `scored ${r.score} against the market` };
    if (r && now > r.at + r.horizonMinutes * 60_000 + GRACE_MS) return { q: 0.5, why: "could not be scored in time; paid half" };
    if (r) return { q: null, why: "waiting for its horizon to pass" };
  }
  switch (d.verdict) {
    case "pass":
      return { q: 1, why: "the jury found it delivered" };
    case "fail":
      return { q: 0, why: "the jury found it did not deliver" };
    case "split":
      return { q: 0.5, why: "the jury split; paid half" };
    case "insufficient":
      return { q: 1, why: "the jury could not decide; paid in full" };
    default:
      return { q: 1, why: "no check was asked; paid in full" };
  }
}

const add = (m: Record<Asset, bigint>, a: Asset, v: bigint) => {
  m[a] = (m[a] ?? 0n) + v;
};

/** Split the escrow by quality. Null while any answer is still waiting to be judged. */
export function planSettlement(s: Settlement, track: TrackRecord | undefined, now = Date.now()): SettlementPlan | null {
  const plan: SettlementPlan = { payouts: [], fee: {}, refund: {}, total: {} };
  for (const d of s.deposits) {
    const { q, why } = quality(d, track, now);
    if (q === null) return null;
    add(plan.total, d.asset, d.amount);
    const earned = (d.amount * BigInt(Math.round(Math.max(0, Math.min(1, q)) * 10_000))) / 10_000n;
    const cut = s.treasury ? (earned * BigInt(s.feeBps)) / 10_000n : 0n;
    add(plan.fee, d.asset, cut);
    add(plan.refund, d.asset, d.amount - earned);
    plan.payouts.push({ seller: d.seller, to: d.beneficiary, asset: d.asset, amount: earned - cut, quality: q, why });
  }
  return plan;
}

/**
 * One atomic transfer out of escrow: every seller's share, Etherate's cut and
 * the refund move together or not at all. The escrow key signs for the debit.
 */
export function settlementTransaction(network: Network, s: Settlement, plan: SettlementPlan): TransferTransaction {
  const tx = new TransferTransaction().setTransactionMemo(`etherate settle ${s.job}`.slice(0, 100));
  const credits = new Map<string, bigint>();
  const credit = (asset: Asset, to: string, v: bigint) => {
    if (v <= 0n) return;
    const k = `${asset}|${to}`;
    credits.set(k, (credits.get(k) ?? 0n) + v);
  };
  for (const p of plan.payouts) credit(p.asset, p.to, p.amount);
  for (const [a, v] of Object.entries(plan.fee)) credit(a, s.treasury!, v);
  for (const [a, v] of Object.entries(plan.refund)) credit(a, s.agent, v);
  const entries = new Set<string>();
  for (const [asset, total] of Object.entries(plan.total)) {
    if (total <= 0n) continue;
    if (asset === "HBAR") tx.addHbarTransfer(s.escrow, Hbar.fromTinybars((-total).toString()));
    else tx.addTokenTransfer(TokenId.fromString(assetInfo(asset).ids[network]!), s.escrow, -total);
    entries.add(s.escrow);
  }
  for (const [k, v] of credits) {
    const [asset, to] = k.split("|") as [Asset, string];
    if (asset === "HBAR") tx.addHbarTransfer(to, Hbar.fromTinybars(v.toString()));
    else tx.addTokenTransfer(TokenId.fromString(assetInfo(asset).ids[network]!), to, v);
    entries.add(to);
  }
  if (entries.size > 10) throw new Error(`a settlement touches ${entries.size} accounts; Hedera allows 10 per transfer`);
  return tx;
}

export async function executeSettlement(client: Client, escrowKey: PrivateKey, network: Network, s: Settlement, plan: SettlementPlan): Promise<string> {
  const tx = settlementTransaction(network, s, plan).freezeWith(client);
  const signed = await tx.sign(escrowKey);
  const resp = await signed.execute(client);
  await resp.getReceipt(client);
  return resp.transactionId.toString();
}

/** Settlements survive restarts: a job's sellers are paid even if the server stopped in between. */
export class SettlementStore {
  private items: Settlement[] = [];

  constructor(private path?: string) {
    if (path && existsSync(path)) this.items = decode(readFileSync(path, "utf8")) as Settlement[];
  }

  private save() {
    if (!this.path) return;
    mkdirSync(dirname(this.path), { recursive: true });
    writeFileSync(this.path, encode(this.items));
  }

  add(s: Settlement): Settlement {
    this.items.push(s);
    this.save();
    return s;
  }

  update(job: string, patch: Partial<Settlement>): Settlement | undefined {
    const s = this.items.find((x) => x.job === job);
    if (s) {
      Object.assign(s, patch);
      this.save();
    }
    return s;
  }

  get(job: string): Settlement | undefined {
    return this.items.find((x) => x.job === job);
  }

  waiting(now = Date.now()): Settlement[] {
    return this.items.filter((s) => s.status === "waiting" && s.settleAfter <= now);
  }

  all(): readonly Settlement[] {
    return this.items;
  }
}
