/**
 * List the tools of every MCP server in mcp.json, and which ones plans can call.
 *   cp mcp.example.json mcp.json && npm run mcp
 * Read-only tools are exposed by default; add "allow": ["tool_name", ...] to a
 * server to choose exactly which. Never allow a tool that moves money.
 */
import { camel, connectMcp, loadMcpConfig, mcpTools } from "../src/mcp/tools.js";

const specs = loadMcpConfig();
if (specs.length === 0) {
  console.log("No mcp.json. Copy mcp.example.json to mcp.json and edit it.");
  process.exit(0);
}
for (const spec of specs) {
  console.log(`\n${spec.name} (${spec.url ?? [spec.command, ...(spec.args ?? [])].join(" ")})`);
  try {
    const client = await connectMcp(spec);
    const { tools } = await client.listTools();
    const exposed = new Set((await mcpTools(spec, client)).tools.map((t) => t.name));
    for (const t of tools) {
      const path = `mcp.${camel(spec.name)}.${camel(t.name)}`;
      const ro = t.annotations?.readOnlyHint === true ? "read-only" : "may write";
      console.log(`  ${exposed.has(path) ? "✓" : "·"} ${t.name}  (${ro})  ${(t.description ?? "").replace(/\s+/g, " ").slice(0, 90)}`);
    }
    console.log(`  ${exposed.size} of ${tools.length} exposed to plans as api.mcp.${camel(spec.name)}.*`);
    await client.close();
  } catch (err) {
    console.log(`  could not connect: ${err instanceof Error ? err.message : String(err)}`);
  }
}
process.exit(0);
