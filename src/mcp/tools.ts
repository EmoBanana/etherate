import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { existsSync, readFileSync } from "node:fs";
import type { Tool } from "../core/types.js";

/**
 * An MCP server whose tools become typed functions on `api.mcp.<server>`.
 * Same shape as Claude Desktop's mcp.json entries, plus `allow`.
 */
export interface McpServerSpec {
  name: string;
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  url?: string;
  headers?: Record<string, string>;
  /**
   * Tools to expose by their MCP names. Without it, only tools the server
   * marks read-only are exposed. Money must move through tools that declare
   * their effect, so never allow an MCP tool that moves money.
   */
  allow?: string[];
  /** At most this many tools from the server (default 15), so declarations stay small. */
  maxTools?: number;
}

/** Read `mcp.json` ({ "mcpServers": { name: { command, args, env } | { url } } }). */
export function loadMcpConfig(path = process.env.MCP_CONFIG || "mcp.json"): McpServerSpec[] {
  if (!existsSync(path)) return [];
  const raw = JSON.parse(readFileSync(path, "utf8")) as { mcpServers?: Record<string, Omit<McpServerSpec, "name">> };
  return Object.entries(raw.mcpServers ?? {}).map(([name, s]) => ({ name, ...s }));
}

export async function connectMcp(spec: McpServerSpec, transport?: Transport): Promise<Client> {
  const client = new Client({ name: "etherate", version: "0.1.0" });
  const t =
    transport ??
    (spec.url
      ? new StreamableHTTPClientTransport(new URL(spec.url), { requestInit: { headers: spec.headers ?? {} } })
      : spec.command
        ? new StdioClientTransport({ command: spec.command, args: spec.args ?? [], env: { ...(process.env as Record<string, string>), ...(spec.env ?? {}) }, stderr: "ignore" })
        : null);
  if (!t) throw new Error(`MCP server ${spec.name} needs a command or a url`);
  await client.connect(t);
  return client;
}

/** "get_funding-rate" -> "getFundingRate", safe as one segment of an api path. */
export function camel(name: string): string {
  const parts = name.replace(/[^A-Za-z0-9]+/g, " ").trim().split(/\s+/).filter(Boolean);
  const joined = parts.map((p, i) => (i === 0 ? p.charAt(0).toLowerCase() + p.slice(1) : p.charAt(0).toUpperCase() + p.slice(1))).join("");
  return /^[a-z]/.test(joined) ? joined : `x${joined}`;
}

type Schema = { type?: string | string[]; properties?: Record<string, Schema>; required?: string[]; items?: Schema; enum?: unknown[]; description?: string; anyOf?: Schema[]; oneOf?: Schema[] };

/** A JSON Schema as a TypeScript type, for the planner's declarations. */
export function schemaToTs(s: Schema | undefined, depth = 0): string {
  if (!s || depth > 4) return "any";
  if (Array.isArray(s.enum)) return s.enum.map((v) => JSON.stringify(v)).join(" | ") || "any";
  const alts = s.anyOf ?? s.oneOf;
  if (alts) return alts.map((a) => schemaToTs(a, depth + 1)).join(" | ");
  const type = Array.isArray(s.type) ? s.type.filter((t) => t !== "null")[0] : s.type;
  switch (type) {
    case "string":
      return "string";
    case "number":
    case "integer":
      return "number";
    case "boolean":
      return "boolean";
    case "array":
      return `${schemaToTs(s.items, depth + 1)}[]`;
    case "object":
    case undefined: {
      const props = Object.entries(s.properties ?? {});
      if (props.length === 0) return type === "object" ? "object" : "any";
      const req = new Set(s.required ?? []);
      return `{ ${props.map(([k, v]) => `${/^[A-Za-z_$][\w$]*$/.test(k) ? k : JSON.stringify(k)}${req.has(k) ? "" : "?"}: ${schemaToTs(v, depth + 1)}`).join("; ")} }`;
    }
    default:
      return "any";
  }
}

/** What a tool call returned: structured content when there is some, else its text, parsed as JSON when it is JSON. */
export function readResult(r: { content?: unknown; structuredContent?: unknown; isError?: unknown }): unknown {
  const text = Array.isArray(r.content)
    ? (r.content as { type?: string; text?: string }[])
        .filter((c) => c.type === "text" && typeof c.text === "string")
        .map((c) => c.text)
        .join("\n")
    : "";
  if (r.isError) throw new Error(text || "the MCP tool failed");
  if (r.structuredContent !== undefined && r.structuredContent !== null) return r.structuredContent;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

/**
 * An MCP server's tools as Etherate tools, `api.mcp.<server>.<tool>`. They are
 * reads: they move nothing through Etherate, so they run for real in dry runs
 * too, and the card, guard and jury see them as data the plan used.
 */
export async function mcpTools(spec: McpServerSpec, client: Client): Promise<{ tools: Tool[]; skipped: string[] }> {
  const { tools } = await client.listTools();
  const server = camel(spec.name);
  const out: Tool[] = [];
  const skipped: string[] = [];
  const max = spec.maxTools ?? 15;
  for (const t of tools) {
    const allowed = spec.allow ? spec.allow.includes(t.name) : t.annotations?.readOnlyHint === true;
    if (!allowed || out.length >= max) {
      skipped.push(`${spec.name}/${t.name}`);
      continue;
    }
    const call = async (args: unknown) =>
      readResult((await client.callTool({ name: t.name, arguments: (args && typeof args === "object" ? args : {}) as Record<string, unknown> })) as never);
    out.push({
      name: `mcp.${server}.${camel(t.name)}`,
      kind: "read",
      description: `${(t.description ?? t.title ?? t.name).replace(/\s+/g, " ").slice(0, 240)} (MCP server ${spec.name})`,
      input: schemaToTs(t.inputSchema as Schema),
      output: t.outputSchema ? schemaToTs(t.outputSchema as Schema) : "any",
      dry: (args) => call(args),
      live: (args) => call(args),
    });
  }
  return { tools: out, skipped };
}
