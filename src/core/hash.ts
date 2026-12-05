import { createHash } from "node:crypto";
import { canonical } from "./codec.js";

export function sha256(text: string): string {
  return "0x" + createHash("sha256").update(text).digest("hex");
}

/** Fingerprint of a plan: the goal and the exact program text. */
export function planHash(goal: string, code: string): string {
  return sha256(canonical([goal, code]));
}
