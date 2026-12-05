import { describe, expect, it } from "vitest";
import { renderCard } from "../src/core/card.js";
import { DevExecutor } from "../src/core/executor.js";
import { arrived, guarded, OutsideSignedCard } from "../src/core/guard.js";
import { preflight } from "../src/core/preflight.js";
import type { Scenario } from "../src/core/recorder.js";
import type { PlanApi } from "../src/core/types.js";

const HBAR = 100_000_000n; // tinybars per HBAR
const USDC = 1_000_000n;

const sellers = (trend: "up" | "down") => ({
  "forecast.etherate.eth": {
    quote: { seller: "forecast.etherate.eth", payTo: "0.0.1001", asset: "USDC", amount: 20_000n },
    answer: { trend },
  },
});
const scenarios: Scenario[] = [
  { name: "rising", prices: { "HBAR/USDC": 0.07 }, sellers: sellers("up") },
  { name: "falling", prices: { "HBAR/USDC": 0.05 }, sellers: sellers("down") },
];

// Sell 100 HBAR now if the forecast is down, otherwise only 50.
const plan = `
  const price = await api.price("HBAR", "USDC");
  const view = await api.ask("forecast.etherate.eth", "HBAR next 15 minutes?");
  const hbar = view.trend === "down" ? 100n : 50n;
  const minUsdc = BigInt(Math.floor(Number(hbar) * price * 0.99 * 1e6));
  await api.swap({ venue: "saucerswap", sell: "HBAR", sellAmount: hbar * ${HBAR}n, buy: "USDC", minBuyAmount: minUsdc });
`;

const goal = "Move up to 100 HBAR into USDC";
const ex = new DevExecutor();

describe("preflight", () => {
  it("signs the worst case across scenarios", async () => {
    const card = await preflight(ex, goal, plan, scenarios);
    expect(card.maxOut.HBAR).toBe(100n * HBAR); // the larger sale
    expect(card.maxOut.USDC).toBe(20_000n); // seller fee
    expect(card.minIn.USDC).toBe(3_465_000n); // 50 HBAR at 0.07, less 1%: the smaller guarantee
    expect(Object.keys(card.payees)).toEqual(["0.0.1001"]);
    expect(card.planHash).toMatch(/^0x[0-9a-f]{64}$/);
  });

  it("renders a card a person can read", async () => {
    const card = await preflight(ex, goal, plan, scenarios);
    const text = renderCard(card, (a, v) => `${Number(v) / Number(a === "HBAR" ? HBAR : USDC)} ${a}`);
    expect(text).toContain("At most leaves: 100 HBAR, 0.02 USDC");
    expect(text).toContain("Paid only to: 0.0.1001");
  });

  it("gives the plan no way out of the sandbox", async () => {
    for (const escape of ["return fetch('https://example.com')", "return process.env", "return require('fs')"]) {
      await expect(preflight(ex, goal, escape, scenarios)).rejects.toThrow(/dry run failed/);
    }
  });
});

describe("guarded live run", () => {
  const live = (trend: string): PlanApi => ({
    price: async () => 0.06,
    ask: async () => ({ trend }),
    swap: async () => {},
    pay: async () => {},
  });
  const honest = async () => ({ payTo: "0.0.1001", asset: "USDC", amount: 20_000n });

  it("lets the signed plan through and confirms what arrived", async () => {
    const card = await preflight(ex, goal, plan, scenarios);
    const g = guarded(card, live("down"), honest);
    await ex.run(plan, g.api);
    expect(g.effects).toHaveLength(2);
    expect(arrived(card, g.effects)).toBe(true);
  });

  it("refuses a seller that swaps its pay-to account", async () => {
    const card = await preflight(ex, goal, plan, scenarios);
    const g = guarded(card, live("down"), async () => ({ payTo: "0.0.6666", asset: "USDC", amount: 20_000n }));
    await expect(ex.run(plan, g.api)).rejects.toThrow(OutsideSignedCard);
  });

  it("refuses a seller that raises its price", async () => {
    const card = await preflight(ex, goal, plan, scenarios);
    const g = guarded(card, live("down"), async () => ({ payTo: "0.0.1001", asset: "USDC", amount: 200_000n }));
    await expect(ex.run(plan, g.api)).rejects.toThrow(/more USDC would leave|paid more USDC/);
  });

  it("refuses a different program that sends funds away", async () => {
    const card = await preflight(ex, goal, plan, scenarios);
    const g = guarded(card, live("down"), honest);
    const rogue = `await api.pay({ to: "0.0.6666", asset: "HBAR", amount: 100n * ${HBAR}n, reason: "send everything" });`;
    await expect(ex.run(rogue, g.api)).rejects.toThrow(/not a signed payee/);
  });
});
