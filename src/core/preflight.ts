import { worstCase } from "./card.js";
import { PlanFailed, type Executor } from "./executor.js";
import { planHash } from "./hash.js";
import type { Toolset } from "./toolset.js";
import type { Card, Effect, Scenario } from "./types.js";

export interface DryRun {
  scenario: string;
  effects: Effect[];
  logs: string[];
  value: unknown;
}

export interface Preflight {
  card: Card;
  runs: DryRun[];
}

/** Dry-run a plan in every scenario and return the card the owner signs. */
export async function preflight(args: {
  executor: Executor;
  toolset: Toolset;
  goal: string;
  code: string;
  scenarios: Scenario[];
  timeoutMs?: number;
}): Promise<Preflight> {
  if (args.scenarios.length === 0) throw new Error("preflight needs at least one scenario");
  const runs: DryRun[] = [];
  for (const s of args.scenarios) {
    const effects: Effect[] = [];
    try {
      const { value, logs } = await args.executor.run(
        args.code,
        args.toolset.paths,
        args.toolset.dryCall(s, (e) => effects.push(e)),
        { timeoutMs: args.timeoutMs ?? 10_000 },
      );
      runs.push({ scenario: s.name, effects, logs, value });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new PlanFailed(`dry run failed in scenario "${s.name}": ${msg}`, err instanceof PlanFailed ? err.logs : []);
    }
  }
  return { card: worstCase(args.goal, planHash(args.goal, args.code), runs), runs };
}
