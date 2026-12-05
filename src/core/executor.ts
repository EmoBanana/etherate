import vm from "node:vm";
import type { PlanApi } from "./types.js";

/** Runs a plan with nothing in scope except the given api. */
export interface Executor {
  run(code: string, api: PlanApi): Promise<unknown>;
}

/**
 * Development executor built on node:vm. The plan sees `api`, `BigInt`, `Math`
 * and `JSON` only: no fetch, no require, no process. node:vm is not a hardened
 * security boundary, so a deployment swaps in an isolate-based executor (for
 * example Cloudflare's Code Mode DynamicWorkerExecutor) behind this interface.
 */
export class DevExecutor implements Executor {
  constructor(private timeoutMs = 5_000) {}

  async run(code: string, api: PlanApi): Promise<unknown> {
    const context = vm.createContext(
      { api: Object.freeze({ ...api }), BigInt, Math, JSON },
      { codeGeneration: { strings: false, wasm: false } },
    );
    const script = new vm.Script(`(async () => {\n${code}\n})()`, { filename: "plan.js" });
    const result = script.runInContext(context, { timeout: this.timeoutMs }) as Promise<unknown>;
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("plan timed out")), this.timeoutMs);
    });
    try {
      return await Promise.race([result, timeout]);
    } finally {
      clearTimeout(timer);
    }
  }
}
