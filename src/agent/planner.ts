import type { Executor } from "../core/executor.js";
import { preflight, type Preflight } from "../core/preflight.js";
import type { Toolset } from "../core/toolset.js";
import type { Scenario } from "../core/types.js";
import type { ChatMessage, ChatModel } from "./models.js";

export function plannerPrompt(toolset: Toolset): string {
  return `You are the planner for Etherate. You write ONE program that carries out the owner's goal using only the functions on \`api\`.

The program is the body of an async function. It is first dry-run against several possible situations, the owner signs its worst case, and then the same program runs for real. So:
- Decide inside the program from what the functions return. Never assume prices or answers.
- Amounts are bigint in the asset's smallest unit. Use BigInt arithmetic; go through BigInt(Math.floor(x)) only when converting from a number.
- Do only what the goal asks. Every write shows up on the owner's card, and anything the goal does not need will be rejected.
- Use only \`api\` and \`console.log\`. There is no fetch, require, process, timers, Date or other globals; read and pass time with \`api.time\` when it exists, because dry runs simulate it.
- A write that fails throws. Catch it when the plan should carry on without it.
- Pass an object to every function, \`{}\` when it takes no arguments.
- Keep it short and plain: no helper libraries, no classes, under about 60 lines.
- Return a short plain object that says what you did.

Functions:
\`\`\`ts
${toolset.declarations()}
\`\`\`

Reply with one \`\`\`js code block and nothing else.`;
}

export function extractCode(reply: string): string {
  const m = reply.match(/```(?:js|javascript|ts|typescript)?[ \t]*\n([\s\S]*?)```/);
  return (m?.[1] ?? reply).trim();
}

export interface Attempt {
  n: number;
  code: string;
  accepted: boolean;
  /** Why the attempt was rejected, in words the model and the owner can read. */
  reason?: string;
}

export interface Draft {
  code: string;
  preflight: Preflight;
  attempts: Attempt[];
}

/**
 * Ask the model for a plan, dry-run it, and feed any failure back until the
 * plan runs in every scenario and passes the check.
 */
export async function draftPlan(args: {
  model: ChatModel;
  executor: Executor;
  toolset: Toolset;
  goal: string;
  scenarios: Scenario[];
  /** Extra facts for the planner, e.g. which sellers exist and what they charge. */
  context?: string;
  /** Return a complaint about the dry run, or null if it is acceptable. */
  check?: (p: Preflight) => string | null;
  maxAttempts?: number;
  onAttempt?: (a: Attempt) => void;
}): Promise<Draft> {
  const messages: ChatMessage[] = [
    { role: "system", content: plannerPrompt(args.toolset) },
    { role: "user", content: `Goal: ${args.goal}${args.context ? `\n\n${args.context}` : ""}` },
  ];
  const max = args.maxAttempts ?? 5;
  const attempts: Attempt[] = [];
  for (let n = 1; n <= max; n++) {
    const reply = await args.model(messages);
    const code = extractCode(reply);
    let reason: string;
    try {
      const p = await preflight({ executor: args.executor, toolset: args.toolset, goal: args.goal, code, scenarios: args.scenarios });
      const complaint = args.check?.(p) ?? null;
      if (!complaint) {
        const ok: Attempt = { n, code, accepted: true };
        attempts.push(ok);
        args.onAttempt?.(ok);
        return { code, preflight: p, attempts };
      }
      reason = complaint;
    } catch (err) {
      reason = err instanceof Error ? err.message : String(err);
    }
    const bad: Attempt = { n, code, accepted: false, reason };
    attempts.push(bad);
    args.onAttempt?.(bad);
    messages.push(
      { role: "assistant", content: reply },
      { role: "user", content: `That plan was rejected: ${reason}\nFix it and reply with the whole program again.` },
    );
  }
  const last = attempts[attempts.length - 1]?.reason ?? "no attempt made";
  throw new Error(`no acceptable plan after ${max} attempts: ${last}`);
}
