import type { Network } from "../core/assets.js";
import { toUnits } from "../core/assets.js";
import type { SellerSpec } from "../market/seller.js";
import type { Jury } from "./jury.js";

const obj = (x: unknown): Record<string, unknown> => (x && typeof x === "object" ? (x as Record<string, unknown>) : {});
const str = (x: unknown, name: string): string => {
  if (typeof x !== "string" || !x.trim()) throw new Error(`${name} is required`);
  return x;
};

/**
 * The jury as an x402 service any agent can buy: a plan check before it acts,
 * or a work check on something it bought. Paid per verdict, only if one is given.
 */
export function jurySeller(args: { jury: Jury; network: Network; payTo: string; name?: string; price?: string }): SellerSpec {
  return {
    name: args.name ?? "jury.etherate.eth",
    service: "Three independent AI jurors from different model families, with sealed votes. Plan check: does this program do what the goal says and nothing else? Work check: does this answer deliver what was asked?",
    network: args.network,
    payTo: args.payTo,
    price: { asset: "USDC", amount: toUnits("USDC", args.price ?? "0.05") },
    input:
      "{ kind: 'plan'; goal: string; code: string; card?: string[]; writes?: string[] } | { kind: 'work'; seller: string; service: string; promised: string; question: string; input?: unknown; answer: unknown }",
    output:
      "{ outcome: 'pass' | 'fail' | 'split' | 'insufficient'; summary: string; seats: { seat: string; family: string; model: string; status: 'voted' | 'unavailable'; vote?: { verdict: string; confidence: number; reason: string }; commit?: string; salt?: string }[] }",
    measurable: false,
    answer: async (_q, input) => {
      const i = obj(input);
      if (i.kind === "plan") {
        const code = str(i.code, "code");
        const goal = str(i.goal, "goal");
        const { sha256 } = await import("../core/hash.js");
        const { canonical } = await import("../core/codec.js");
        return args.jury.planCheck({
          goal,
          code,
          planHash: sha256(canonical([goal, code])),
          card: Array.isArray(i.card) ? i.card.map(String).slice(0, 20) : [],
          writes: Array.isArray(i.writes) ? i.writes.map(String).slice(0, 50) : [],
        });
      }
      if (i.kind === "work") {
        return args.jury.workCheck({
          seller: str(i.seller, "seller"),
          service: str(i.service, "service"),
          promised: typeof i.promised === "string" ? i.promised : "",
          question: typeof i.question === "string" ? i.question : "",
          input: i.input,
          answer: i.answer,
        });
      }
      throw new Error("input.kind must be 'plan' or 'work'");
    },
  };
}
