import { describe, expect, it } from "vitest";
import { draftPlan, extractCode, type ChatModel } from "../src/agent/planner.js";
import { DevExecutor } from "../src/core/executor.js";
import type { Scenario } from "../src/core/recorder.js";

const scenarios: Scenario[] = [{ name: "flat", prices: { "HBAR/USDC": 0.06 }, sellers: {} }];
const swap = (hbar: number) =>
  "```js\nconst p = await api.price('HBAR','USDC');\nawait api.swap({ venue: 'saucerswap', sell: 'HBAR', sellAmount: " +
  `${hbar}n * 100000000n, buy: 'USDC', minBuyAmount: BigInt(Math.floor(${hbar} * p * 0.99 * 1e6)) });\n` + "```";

const scripted = (replies: string[]): { model: ChatModel; seen: string[] } => {
  const seen: string[] = [];
  let i = 0;
  return { seen, model: async (m) => { seen.push(m[m.length - 1]!.content); return replies[i++]!; } };
};

describe("planner", () => {
  it("pulls the program out of a fenced reply", () => {
    expect(extractCode("Sure!\n```js\nawait api.price('A','B');\n```\nDone")).toBe("await api.price('A','B');");
  });

  it("revises after a broken plan and an over-limit plan", async () => {
    const { model, seen } = scripted(["```js\nawait api.nope();\n```", swap(500), swap(100)]);
    const draft = await draftPlan({
      model, executor: new DevExecutor(), goal: "Move up to 100 HBAR into USDC", context: "", scenarios,
      check: (c) => ((c.maxOut.HBAR ?? 0n) > 100n * 100_000_000n ? "sells more than 100 HBAR" : null),
    });
    expect(draft.attempts).toBe(3);
    expect(draft.card.maxOut.HBAR).toBe(100n * 100_000_000n);
    expect(seen[1]).toContain("dry run failed");
    expect(seen[2]).toContain("sells more than 100 HBAR");
  });

  it("gives up after the attempt limit", async () => {
    const { model } = scripted(["x(", "x(", "x("]);
    await expect(draftPlan({ model, executor: new DevExecutor(), goal: "g", context: "", scenarios, maxAttempts: 3 })).rejects.toThrow(/no acceptable plan after 3/);
  });
});
