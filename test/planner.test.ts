import { describe, expect, it } from "vitest";
import type { ChatModel } from "../src/agent/models.js";
import { draftPlan, extractCode, plannerPrompt } from "../src/agent/planner.js";
import { SandboxExecutor } from "../src/core/executor.js";
import type { Scenario } from "../src/core/types.js";
import { testToolset } from "./helpers/tools.js";

const scenarios: Scenario[] = [{ name: "flat", data: { "market.price": 0.06 } }];
const swap = (hbar: number) =>
  "```js\nconst p = await api.market.price({ base: 'HBAR', quote: 'USDC' });\nawait api.dex.swap({ sell: 'HBAR', sellAmount: " +
  `${hbar}n * 100000000n, buy: 'USDC', minBuyAmount: BigInt(Math.floor(${hbar} * p * 0.99 * 1e6)) });\nreturn { hbar: ${hbar} };\n` +
  "```";

const scripted = (replies: string[]): { model: ChatModel; seen: string[] } => {
  const seen: string[] = [];
  let i = 0;
  return {
    seen,
    model: async (m) => {
      seen.push(m[m.length - 1]!.content);
      return replies[i++]!;
    },
  };
};

describe("planner", () => {
  it("pulls the program out of a fenced reply", () => {
    expect(extractCode("Sure!\n```js\nawait api.market.price({});\n```\nDone")).toBe("await api.market.price({});");
  });

  it("shows the planner every tool as a typed function", () => {
    expect(plannerPrompt(testToolset())).toContain("price(args: { base: Asset; quote: Asset }): Promise<number>;");
  });

  it("revises after a broken plan and an over-limit plan", async () => {
    const { model, seen } = scripted(["```js\nawait api.nope();\n```", swap(500), swap(100)]);
    const draft = await draftPlan({
      model,
      executor: new SandboxExecutor(),
      toolset: testToolset(),
      goal: "Move up to 100 HBAR into USDC",
      scenarios,
      check: (p) => ((p.card.maxOut.HBAR ?? 0n) > 100n * 100_000_000n ? "it sells more than 100 HBAR" : null),
    });
    expect(draft.attempts.map((a) => a.accepted)).toEqual([false, false, true]);
    expect(draft.preflight.card.maxOut.HBAR).toBe(100n * 100_000_000n);
    expect(seen[1]).toMatch(/dry run failed.*api\.nope|not a function/);
    expect(seen[2]).toContain("it sells more than 100 HBAR");
  });

  it("gives up after the attempt limit", async () => {
    const { model } = scripted(["x(", "x(", "x("]);
    await expect(
      draftPlan({ model, executor: new SandboxExecutor(), toolset: testToolset(), goal: "g", scenarios, maxAttempts: 3 }),
    ).rejects.toThrow(/no acceptable plan after 3/);
  });
});
