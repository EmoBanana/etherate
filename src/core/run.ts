import { liveDeadlineMs } from "./card.js";
import { PlanFailed, type Executor } from "./executor.js";
import { Guard } from "./guard.js";
import { planHash } from "./hash.js";
import type { Toolset } from "./toolset.js";
import type { Card, Step } from "./types.js";

export interface LiveRun {
  ok: boolean;
  value?: unknown;
  error?: string;
  logs: string[];
  steps: Step[];
  guard: Guard;
}

/**
 * Run the exact program the owner signed, with every write held to the card.
 * A different program, even one character off, is refused before it starts.
 */
export async function runSigned(args: {
  executor: Executor;
  toolset: Toolset;
  card: Card;
  code: string;
  timeoutMs?: number;
  /** Called as each step happens, for live progress. */
  onStep?: (s: Step) => void;
  signal?: AbortSignal;
}): Promise<LiveRun> {
  if (planHash(args.card.goal, args.code) !== args.card.planHash) {
    throw new Error("this program is not the one that was signed");
  }
  const guard = new Guard(args.card);
  const steps: Step[] = [];
  const onStep = (s: Step) => {
    steps.push(s);
    args.onStep?.(s);
  };
  try {
    const { value, logs } = await args.executor.run(args.code, args.toolset.paths, args.toolset.liveCall(guard.admit, onStep, guard.complete), {
      timeoutMs: args.timeoutMs ?? liveDeadlineMs(args.card),
      signal: args.signal,
    });
    return { ok: true, value, logs, steps, guard };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
      logs: err instanceof PlanFailed ? err.logs : [],
      steps,
      guard,
    };
  }
}
