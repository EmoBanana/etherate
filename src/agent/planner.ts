import type { Executor } from "../core/executor.js";
import { preflight } from "../core/preflight.js";
import type { Scenario } from "../core/recorder.js";
import type { Card } from "../core/types.js";

/** Any chat model behind an OpenAI-style endpoint (Ollama, Gemini API, ...). */
export type ChatModel = (messages: { role: "system" | "user" | "assistant"; content: string }[]) => Promise<string>;

export function openAiCompatible(opts: { baseUrl: string; model: string; apiKey?: string }): ChatModel {
  return async (messages) => {
    const res = await fetch(`${opts.baseUrl.replace(/\/$/, "")}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", ...(opts.apiKey ? { authorization: `Bearer ${opts.apiKey}` } : {}) },
      body: JSON.stringify({ model: opts.model, messages, temperature: 0.2 }),
    });
    if (!res.ok) throw new Error(`planner model returned ${res.status}`);
    const body = (await res.json()) as { choices: { message: { content: string } }[] };
    return body.choices[0]?.message.content ?? "";
  };
}

const SYSTEM = `You write one JavaScript program that carries out the owner's goal.
The only thing in scope is \`api\`:
  api.price(base, quote): Promise<number>
  api.ask(sellerName, question): Promise<object>   // paid; costs the seller's quoted fee
  api.swap({ venue, sell, sellAmount, buy, minBuyAmount }): Promise<void>   // amounts are BigInt, smallest units
  api.pay({ to, asset, amount, reason }): Promise<void>
Rules: use await. Amounts are BigInt. Always set minBuyAmount from the current price.
No imports, no fetch, no other globals. Reply with one \`\`\`js code block and nothing else.`;

export function extractCode(reply: string): string {
  const m = reply.match(/```(?:js|javascript|ts|typescript)?\s*\n([\s\S]*?)```/);
  return (m?.[1] ?? reply).trim();
}

export interface Draft {
  code: string;
  card: Card;
  attempts: number;
}

/**
 * Ask the model for a plan, dry-run it, and feed any failure back until the
 * plan runs in every scenario and passes the owner's check.
 */
export async function draftPlan(args: {
  model: ChatModel;
  executor: Executor;
  goal: string;
  context: string; // sellers available, assets and their units
  scenarios: Scenario[];
  check?: (card: Card) => string | null; // return a complaint, or null if acceptable
  maxAttempts?: number;
}): Promise<Draft> {
  const messages: Parameters<ChatModel>[0] = [
    { role: "system", content: SYSTEM },
    { role: "user", content: `Goal: ${args.goal}\n\n${args.context}` },
  ];
  const max = args.maxAttempts ?? 5;
  let last = "no attempt made";
  for (let attempt = 1; attempt <= max; attempt++) {
    const reply = await args.model(messages);
    const code = extractCode(reply);
    try {
      const card = await preflight(args.executor, args.goal, code, args.scenarios);
      const complaint = args.check?.(card) ?? null;
      if (!complaint) return { code, card, attempts: attempt };
      last = complaint;
    } catch (err) {
      last = (err as Error).message;
    }
    messages.push({ role: "assistant", content: reply }, { role: "user", content: `That plan was rejected: ${last}\nFix it and reply with the full program again.` });
  }
  throw new Error(`no acceptable plan after ${max} attempts: ${last}`);
}
