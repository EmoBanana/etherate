import { worstCase } from "./card.js";
import type { Executor } from "./executor.js";
import { planHash } from "./hash.js";
import { recorder, type Scenario } from "./recorder.js";
import type { Card } from "./types.js";

/** Dry-run a plan in every scenario and return the card the owner signs. */
export async function preflight(executor: Executor, goal: string, code: string, scenarios: Scenario[]): Promise<Card> {
  const runs = [];
  for (const s of scenarios) {
    const { api, effects } = recorder(s);
    try {
      await executor.run(code, api);
    } catch (err) {
      throw new Error(`dry run failed in scenario "${s.name}": ${(err as Error).message}`);
    }
    runs.push(effects);
  }
  return worstCase(goal, planHash(goal, code), runs);
}
