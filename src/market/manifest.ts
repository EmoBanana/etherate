import type { Network } from "../core/assets.js";

/** What a seller publishes for free at GET /. The binding price is still the 402 quote. */
export interface SellerManifest {
  name: string;
  service: string;
  network: Network;
  price: { asset: string; amount: string; tokenId: string; payTo: string };
  /** TypeScript type of the optional `input` the seller understands. */
  input: string;
  /** TypeScript type of the answer. */
  output: string;
  /**
   * True when answers can be scored against what later happens (a price
   * forecast). Measurable answers are scored, never sent to the jury.
   */
  measurable: boolean;
  /** A typical answer, used to simulate this seller in dry runs. */
  example?: unknown;
  /**
   * How the seller is paid. Absent: directly, when it answers. "escrow": the
   * fee goes to an escrow account and is paid out by quality when the job
   * settles, all sellers in one atomic transfer.
   */
  settlement?: { mode: "escrow"; escrow: string; beneficiary: string; terms: string };
}
