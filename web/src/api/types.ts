// Copied from src/api/types.ts by `npm run types:sync`. Change the backend's copy, then sync.

/**
 * The HTTP API contract the frontend builds against. Amounts are strings of
 * smallest units (bigint does not survive JSON); `display` is ready to show.
 */

export type JobStatus =
  | "planning" // the agent is drafting and dry-running its program
  | "checking" // the jury is reviewing the program
  | "awaiting_signature" // the card is ready; the owner signs once
  | "running" // the signed program is running for real
  | "completed"
  | "failed"
  | "cancelled";

export interface AmountView {
  asset: string;
  amount: string;
  display: string;
}

export interface CardView {
  /** The lines to show above the "Sign once" button, in order. */
  lines: string[];
  maxOut: AmountView[];
  minIn: AmountView[];
  recipients: { id: string; name: string; caps: AmountView[] }[];
  scenarios: string[];
  /** Longest the plan waits, e.g. "12 min", when it waits at all. */
  maxDuration?: string;
}

export interface SeatView {
  seat: string;
  family: string;
  model: string;
  status: "voted" | "unavailable";
  verdict?: "pass" | "fail" | "unsure";
  confidence?: number;
  reason?: string;
  /** Hash of the sealed vote, published before any vote was revealed. */
  commit?: string;
  error?: string;
}

export interface VerdictView {
  kind: "plan" | "work";
  /** What was judged: the plan hash, or the seller and question. */
  subject: string;
  outcome: "pass" | "fail" | "split" | "insufficient";
  /** One line for the card, e.g. "Jury: 3 of 3 say this matches your goal". */
  summary: string;
  seats: SeatView[];
}

export interface StepView {
  at: string;
  tool: string;
  label: string;
  status: "done" | "refused" | "failed";
  txId?: string;
  link?: string;
  detail?: string;
}

export interface AuditView {
  /** The Hedera Consensus Service topic, when the trail is on Hedera. */
  topicId?: string;
  link?: string;
  messages: { type: string; at: string; seq?: number; link?: string; error?: string }[];
}

export interface TradeView {
  at: string;
  sold: AmountView;
  bought: AmountView;
  txId: string;
  /** HashScan; empty in paper mode, where nothing reached a chain. */
  link: string;
}

export interface PurchaseView {
  at: string;
  seller: string;
  question: string;
  paid: AmountView;
  txId?: string;
  link?: string;
  /** Measurable answers are scored against the market later; the rest can go to the jury. */
  measurable: boolean;
  answer: unknown;
}

export interface BenchmarkView {
  pair: string;
  trades: number;
  sold: string;
  bought: string;
  from: string;
  to: string;
  agentPrice: number;
  dcaPrice: number;
  /** Positive: the agent's timing beat plain DCA over the same window. */
  edgeBps: number;
}

/** Sellers paid into escrow are paid by quality once every answer can be judged, in one transfer. */
export interface SettlementView {
  status: "waiting" | "settled" | "failed";
  /** When every answer can be judged (forecast horizons passed). */
  settleAfter: string;
  escrow: string;
  deposits: { seller: string; paid: AmountView; measurable: boolean; txId?: string; link?: string }[];
  /** Once settled: what each seller earned, and why. */
  payouts: { seller: string; to: string; paid: AmountView; quality: number; why: string }[];
  /** Etherate's cut of what sellers earned. */
  fee: AmountView[];
  /** What sellers did not earn, back to the agent. */
  refund: AmountView[];
  txId?: string;
  link?: string;
  settledAt?: string;
  error?: string;
}

export interface FeeView {
  kind: "plan" | "work";
  paid: AmountView;
  txId?: string;
  link?: string;
  error?: string;
}

export interface RunView {
  startedAt: string;
  finishedAt?: string;
  steps: StepView[];
  /** Did the writes that went through guarantee the signed minimums? */
  arrived?: boolean;
  result?: unknown;
  error?: string;
  logs: string[];
  trades: TradeView[];
  purchases: PurchaseView[];
  benchmark?: BenchmarkView;
}

export interface JobView {
  id: string;
  goal: string;
  status: JobStatus;
  createdAt: string;
  updatedAt: string;
  options: { planCheck: boolean; workCheck: boolean };
  /** Each draft the planner wrote, and why the rejected ones were rejected. */
  attempts: { n: number; accepted: boolean; reason?: string }[];
  plan?: { code: string; hash: string };
  card?: CardView;
  jury: { plan?: VerdictView; work: VerdictView[]; fees: FeeView[] };
  /** Present once the card is ready. `owner` is empty when the server has no OWNER_ADDRESS. */
  signing?: { owner: string; message: string; expiresAt: string; signedAt?: string; by?: "owner" | "local" };
  run?: RunView;
  settlement?: SettlementView;
  audit: AuditView;
  error?: string;
}

export interface StatsView {
  jobs: number;
  completed: number;
  /** Seller fees paid out of escrow by quality, and refunded to agents. */
  sellers: { paid: AmountView[]; refunded: AmountView[]; settlements: number };
  /** What Etherate earned: its cut at settlement and jury fees. */
  revenue: { marketFees: AmountView[]; juryFees: AmountView[] };
}

export interface SellerView {
  name: string;
  url: string;
  service: string;
  status: "online" | "offline";
  price?: AmountView & { payTo: string };
  measurable?: boolean;
  /** Mean score of scored answers (0 to 1), for measurable sellers. */
  track?: { answers: number; scored: number; score: number | null };
  /** When the seller was found through ENS: its records, and whether its endpoint matches them. */
  ens?: { verified: boolean; records: Record<string, string>; error?: string };
}

export interface ConfigView {
  network: string;
  owner: string;
  agentAccount?: string;
  explorer: string;
  planner?: string;
  audit?: { topicId: string; link: string };
  /** The ENS name the seller directory is read from (Sepolia), with its records. */
  ens?: { name: string; records: Record<string, string>; app: string };
  jury: { seats: { seat: string; family: string; model: string }[]; planCheckPrice?: AmountView; workCheckPrice?: AmountView; warnings: string[] };
}

/** One payout through the Bloxchain treasury, allowed or refused by the account itself. */
export interface PayoutView {
  at: string;
  /** signed: the owner signed it. agent: the agent alone. token: a token outside the policy. */
  kind: "signed" | "agent" | "token";
  /** What the account's rule should do with it. */
  expected: "allowed" | "refused";
  ok: boolean;
  label: string;
  /** The protocol's own name for a refusal, e.g. SignerNotAuthorized or TargetNotWhitelisted. */
  reason?: string;
  detail?: string;
  txHash?: string;
  /** Block explorer; absent in paper mode. */
  link?: string;
}

/** Etherate's treasury: a Bloxchain account (Base Sepolia by default) whose rule mirrors the card. */
export interface TreasuryView {
  /** False until BLOX_OWNER_KEY and BLOX_AGENT_KEY are set. */
  configured: boolean;
  paper?: boolean;
  /** What to do next, while it isn't ready. */
  setup?: string;
  network?: string;
  chainId?: number;
  account?: { address: string; link?: string };
  owner?: string;
  agent?: string;
  /** wallet: the owner signs each payout in their own wallet. server: this server holds the owner's test key. */
  ownerSigns?: "wallet" | "server";
  /** For a wallet to switch to this network before signing. */
  chain?: { id: number; name: string; rpcUrl: string; explorer?: string };
  token?: { address: string; symbol: string; link?: string };
  balance?: string;
  /** The account's rule, in plain lines. */
  policy: string[];
  /** Newest first. */
  payouts: PayoutView[];
  error?: string;
}

/** An owner payout waiting for the owner's wallet signature (EIP-712, eth_signTypedData_v4). */
export interface PreparedPayoutView {
  id: string;
  kind: "signed" | "token";
  label: string;
  /** The address that must sign: the treasury's owner. */
  signer: string;
  chain: { id: number; name: string; rpcUrl: string; explorer?: string };
  /** The payload to sign as is; numbers are decimal strings. */
  typedData: { domain: Record<string, unknown>; types: Record<string, { name: string; type: string }[]>; primaryType: string; message: Record<string, unknown> };
  expiresAt: string;
}
