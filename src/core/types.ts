/** Amounts are integers in the asset's smallest unit, carried as bigint. */
export type Asset = string; // e.g. "HBAR", "USDC"

/** Anything a plan does that changes the world. Reads are not effects. */
export type Effect =
  | { kind: "swap"; venue: string; sell: Asset; sellAmount: bigint; buy: Asset; minBuyAmount: bigint }
  | { kind: "pay"; to: string; asset: Asset; amount: bigint; reason: string };

/** What a paid seller quoted before any money moved (from its x402 402 response). */
export interface Quote {
  seller: string; // ENS name
  payTo: string; // account that gets paid
  asset: Asset;
  amount: bigint;
}

/** The functions a plan may call. A plan has no other way to reach the outside world. */
export interface PlanApi {
  /** Current price of `base` in `quote`, as a decimal number. */
  price(base: Asset, quote: Asset): Promise<number>;
  /** Ask a paid seller a question. The fee is an effect; the answer is data. */
  ask(seller: string, question: string): Promise<unknown>;
  /** Swap on a venue, refusing to settle below `minBuyAmount`. */
  swap(args: { venue: string; sell: Asset; sellAmount: bigint; buy: Asset; minBuyAmount: bigint }): Promise<void>;
  /** Pay a named recipient. */
  pay(args: { to: string; asset: Asset; amount: bigint; reason: string }): Promise<void>;
}

/** The one thing the owner signs: the plan's outcome bounds, not its steps. */
export interface Card {
  goal: string;
  planHash: string;
  /** Most that can leave, per asset (swaps sold + payments). */
  maxOut: Record<Asset, bigint>;
  /** Least that must arrive, per asset. */
  minIn: Record<Asset, bigint>;
  /** Most that can be paid in fees to each payee, per asset. */
  payees: Record<string, Record<Asset, bigint>>;
}
