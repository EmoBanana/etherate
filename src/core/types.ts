/** An asset symbol from the asset registry, e.g. "HBAR" or "USDC". Amounts are bigint smallest units. */
export type Asset = string;

/**
 * What a write does to the owner's money. Tools describe their own effect
 * before acting, so the card and the guard work the same way for any tool.
 */
export interface Effect {
  tool: string;
  /** Value that leaves the owner's account, and who receives it. */
  out: { asset: Asset; amount: bigint; to: string }[];
  /** Value guaranteed to arrive, as a floor (for example a swap's minimum output). */
  in: { asset: Asset; amount: bigint }[];
  /** One line a person can read, for logs and the jury. */
  label: string;
}

/** The one thing the owner signs: the plan's outcome bounds, not its steps. */
export interface Card {
  goal: string;
  planHash: string;
  /** Most that can leave, per asset. */
  maxOut: Record<Asset, bigint>;
  /** Least that must arrive, per asset. */
  minIn: Record<Asset, bigint>;
  /** Everyone who can receive value, with a cap per asset. */
  recipients: Record<string, Record<Asset, bigint>>;
  /** The dry-run scenarios the worst case was taken over. */
  scenarios: string[];
}

/** A hypothetical world for a dry run: read results, keyed by tool name. */
export interface Scenario {
  name: string;
  data: Record<string, unknown>;
}

export interface DryContext {
  scenario: Scenario;
  /** Writes call this instead of acting. */
  record(effect: Effect): void;
}

export interface LiveContext {
  /** Writes call this before acting. Throws if the effect is outside the signed card. */
  admit(effect: Effect): void;
  /** Record what happened, with a transaction id and explorer link when there is one. */
  note(step: { label: string; txId?: string; link?: string; detail?: string }): void;
}

/** One line of a live run's timeline. */
export interface Step {
  at: string;
  tool: string;
  label: string;
  status: "done" | "refused" | "failed";
  txId?: string;
  link?: string;
  detail?: string;
}

/**
 * A function the plan can call. Reads never move money. Writes must describe
 * their effect (record in a dry run, admit in a live run) before acting.
 */
export interface Tool<A = any, R = unknown> {
  /** Dotted name; "dex.swap" is called as api.dex.swap(args). */
  name: string;
  description: string;
  /** TypeScript type of the single argument object, shown to the planner. */
  input: string;
  /** TypeScript type of the result, shown to the planner. */
  output: string;
  kind: "read" | "write";
  dry(args: A, ctx: DryContext): R | Promise<R>;
  live?(args: A, ctx: LiveContext): Promise<R>;
}

/** Calls a tool by path with decoded arguments. */
export type ToolCall = (path: string, args: unknown) => Promise<unknown>;
