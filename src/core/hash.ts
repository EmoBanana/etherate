import { createHash } from "node:crypto";

/** Fingerprint of a plan: the goal and the exact program text. */
export function planHash(goal: string, code: string): string {
  const h = createHash("sha256");
  h.update(JSON.stringify([goal, code]));
  return "0x" + h.digest("hex");
}
