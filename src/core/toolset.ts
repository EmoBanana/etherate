import { knownAssets } from "./assets.js";
import { OutsideSignedCard } from "./guard.js";
import type { DryContext, Effect, LiveContext, Scenario, Step, Tool, ToolCall } from "./types.js";

const NAME = /^[a-z][A-Za-z0-9]*(\.[a-z][A-Za-z0-9]*)+$/;

/**
 * The functions a plan can call. Any tool source (built-in, MCP server, x402
 * seller) registers here; the plan sees them as typed functions on `api`.
 */
export class Toolset {
  private tools = new Map<string, Tool>();

  add(...tools: Tool[]): this {
    for (const t of tools) {
      if (!NAME.test(t.name)) throw new Error(`tool name must look like "group.action": ${t.name}`);
      if (this.tools.has(t.name)) throw new Error(`tool registered twice: ${t.name}`);
      for (const other of this.tools.keys()) {
        if (other.startsWith(t.name + ".") || t.name.startsWith(other + ".")) {
          throw new Error(`tool ${t.name} clashes with ${other}`);
        }
      }
      this.tools.set(t.name, t);
    }
    return this;
  }

  get(name: string): Tool | undefined {
    return this.tools.get(name);
  }

  get paths(): string[] {
    return [...this.tools.keys()].sort();
  }

  list(): Tool[] {
    return this.paths.map((p) => this.tools.get(p)!);
  }

  /** TypeScript declarations the planner writes against. */
  declarations(): string {
    type Node = { children: Map<string, Node>; tool?: Tool };
    const root: Node = { children: new Map() };
    for (const t of this.list()) {
      let node = root;
      for (const part of t.name.split(".")) {
        if (!node.children.has(part)) node.children.set(part, { children: new Map() });
        node = node.children.get(part)!;
      }
      node.tool = t;
    }
    const render = (node: Node, indent: string): string[] => {
      const lines: string[] = [];
      for (const [key, child] of node.children) {
        if (child.tool) {
          const t = child.tool;
          lines.push(`${indent}/** ${t.description}${t.kind === "write" ? " Moves money." : ""} */`);
          lines.push(`${indent}${key}(args: ${t.input}): Promise<${t.output}>;`);
        } else {
          lines.push(`${indent}${key}: {`, ...render(child, indent + "  "), `${indent}};`);
        }
      }
      return lines;
    };
    const assets = knownAssets()
      .map((a) => `"${a.symbol}"`)
      .join(" | ");
    return [
      `/** Amounts are bigint in the asset's smallest unit: ${knownAssets()
        .map((a) => `${a.symbol} has ${a.decimals} decimals`)
        .join(", ")}. */`,
      `type Asset = ${assets || "string"};`,
      `declare const api: {`,
      ...render(root, "  "),
      `};`,
    ].join("\n");
  }

  private resolve(path: string): Tool {
    const tool = this.tools.get(path);
    if (!tool) throw new Error(`no such tool: api.${path}`);
    return tool;
  }

  /** Calls for a dry run: writes are recorded, never performed. */
  dryCall(scenario: Scenario, record: (e: Effect) => void): ToolCall {
    return async (path, args) => {
      const tool = this.resolve(path);
      const ctx: DryContext = {
        scenario,
        record: (e) => {
          if (tool.kind !== "write") throw new Error(`read tool ${path} tried to move money`);
          record(e);
        },
      };
      return tool.dry(args as never, ctx);
    };
  }

  /**
   * Calls for a live run: every write must be admitted before it acts. Each
   * write, refusal and failure is reported to `onStep` for the timeline.
   */
  liveCall(admit: (e: Effect) => void, onStep?: (s: Step) => void): ToolCall {
    return async (path, args) => {
      const tool = this.resolve(path);
      if (!tool.live) throw new Error(`api.${path} is only available in a dry run`);
      let label = path;
      let noted = false;
      const step = (s: Omit<Step, "at" | "tool">) => onStep?.({ at: new Date().toISOString(), tool: path, ...s });
      const ctx: LiveContext = {
        admit: (e) => {
          if (tool.kind !== "write") throw new Error(`read tool ${path} tried to move money`);
          label = e.label;
          admit(e);
        },
        note: (n) => {
          noted = true;
          step({ status: "done", ...n });
        },
      };
      try {
        const result = await tool.live(args as never, ctx);
        if (tool.kind === "write" && !noted) step({ status: "done", label });
        return result;
      } catch (err) {
        const detail = err instanceof Error ? err.message : String(err);
        if (err instanceof OutsideSignedCard) step({ status: "refused", label, detail });
        else if (tool.kind === "write") step({ status: "failed", label, detail });
        throw err;
      }
    };
  }
}

/** Look up a scenario value for a tool: a constant, or a function of the call's arguments. */
export function fromScenario<T>(scenario: Scenario, tool: string, args: unknown): T {
  const entry = scenario.data[tool];
  if (entry === undefined) throw new Error(`scenario "${scenario.name}" has no data for ${tool}`);
  return (typeof entry === "function" ? (entry as (a: unknown) => T)(args) : entry) as T;
}
