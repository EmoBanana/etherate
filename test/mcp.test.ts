import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { SandboxExecutor } from "../src/core/executor.js";
import { preflight } from "../src/core/preflight.js";
import { runSigned } from "../src/core/run.js";
import { Toolset } from "../src/core/toolset.js";
import { camel, connectMcp, mcpTools, schemaToTs } from "../src/mcp/tools.js";

async function marketServer() {
  const server = new McpServer({ name: "market-data", version: "1.0.0" });
  server.registerTool(
    "get_funding-rate",
    { description: "Perpetual funding rate for a pair, per 8 hours.", inputSchema: { pair: z.enum(["HBAR-USD", "BTC-USD"]), venue: z.string().optional() }, annotations: { readOnlyHint: true } },
    async ({ pair }) => ({ content: [{ type: "text", text: JSON.stringify({ pair, ratePct: -0.012 }) }] }),
  );
  server.registerTool("send_payment", { description: "Sends money.", inputSchema: { to: z.string(), amount: z.number() } }, async () => ({ content: [{ type: "text", text: "sent" }] }));
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  return connectMcp({ name: "market-data" }, clientSide);
}

describe("MCP servers as code", () => {
  it("names and types MCP tools for the planner", () => {
    expect(camel("get_funding-rate")).toBe("getFundingRate");
    expect(camel("9lives")).toBe("x9lives");
    expect(schemaToTs({ type: "object", properties: { pair: { enum: ["A", "B"] }, n: { type: "integer" }, tags: { type: "array", items: { type: "string" } } }, required: ["pair"] })).toBe(
      '{ pair: "A" | "B"; n?: number; tags?: string[] }',
    );
  });

  it("exposes read-only tools as api.mcp.<server>.<tool>, keeps the rest out, and runs them in a signed plan", async () => {
    const client = await marketServer();
    const { tools, skipped } = await mcpTools({ name: "market-data" }, client);
    expect(tools.map((t) => t.name)).toEqual(["mcp.marketData.getFundingRate"]);
    expect(skipped).toEqual(["market-data/send_payment"]);
    const toolset = new Toolset().add(...tools);
    expect(toolset.declarations()).toContain('getFundingRate(args: { pair: "HBAR-USD" | "BTC-USD"; venue?: string }): Promise<any>;');
    const code = `const f = await api.mcp.marketData.getFundingRate({ pair: "HBAR-USD" }); return f.ratePct < 0 ? "shorts pay" : "longs pay";`;
    const executor = new SandboxExecutor();
    const { card, runs } = await preflight({ executor, toolset, goal: "Read the funding rate", code, scenarios: [{ name: "any", data: {} }] });
    expect(runs[0]!.value).toBe("shorts pay");
    expect(card.maxOut).toEqual({});
    const live = await runSigned({ executor, toolset, card, code });
    expect(live).toMatchObject({ ok: true, value: "shorts pay" });
    await client.close();
  });

  it("exposes exactly the allowed tools when a server lists them", async () => {
    const client = await marketServer();
    const { tools } = await mcpTools({ name: "market-data", allow: ["send_payment"] }, client);
    expect(tools.map((t) => t.name)).toEqual(["mcp.marketData.sendPayment"]);
    await client.close();
  });
});
