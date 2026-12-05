import { Worker } from "node:worker_threads";
import ts from "typescript";
import { decode, encode } from "./codec.js";
import type { ToolCall } from "./types.js";

export interface RunResult {
  value: unknown;
  logs: string[];
}

/** Runs a plan with nothing in scope except `api` (the tools) and a log-only `console`. */
export interface RunOptions {
  timeoutMs?: number;
  /** Stop the plan before its next step. A call already under way still finishes. */
  signal?: AbortSignal;
}

export interface Executor {
  run(code: string, paths: string[], call: ToolCall, opts?: RunOptions): Promise<RunResult>;
}

/** The plan itself failed: it threw, timed out, or broke the sandbox's rules. */
export class PlanFailed extends Error {
  constructor(message: string, readonly logs: string[] = []) {
    super(message);
  }
}

/** Accept TypeScript from the planner: strip types, keep the program as written. */
export function toJs(code: string): string {
  const wrapped = `async function __plan(api: any, console: any) {\n${code}\n}`;
  const { outputText } = ts.transpileModule(wrapped, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None },
    reportDiagnostics: false,
  });
  return outputText.slice(outputText.indexOf("{") + 1, outputText.lastIndexOf("}"));
}

/*
 * The plan runs in a vm context inside a worker thread with an empty
 * environment. Nothing from the host ever crosses into the plan's realm:
 * the plan enqueues tool calls as strings, the worker drains the queue from
 * outside, and results come back as strings. So the plan cannot reach the
 * host's Function, process or keys, and the host can kill it at any time.
 */
const BOOT = `(function (PATHS_JSON) {
  "use strict";
  const stringify = JSON.stringify, parse = JSON.parse;
  const freeze = Object.freeze, keys = Object.keys, isArray = Array.isArray;
  const P = Promise, E = Error, Big = BigInt, Str = String;
  const PATHS = parse(PATHS_JSON);
  const queue = [];
  const logs = [];
  const state = { done: false, ok: false, value: "null", error: "" };
  const enc = (v) => stringify(v === undefined ? null : v, (k, x) => typeof x === "bigint" ? { $bigint: x.toString() } : x);
  const dec = (s) => parse(s, (k, x) => (x !== null && typeof x === "object" && !isArray(x) && typeof x.$bigint === "string" && keys(x).length === 1) ? Big(x.$bigint) : x);
  let seq = 0;
  const call = (path, args) => new P((resolve, reject) => {
    let payload;
    try { payload = enc(args); } catch (e) { reject(new E("api." + path + ": arguments must be plain data")); return; }
    seq = seq + 1;
    queue[queue.length] = freeze({
      id: seq, path: path, payload: payload,
      ok: (s) => { let v; try { v = dec(s); } catch (e) { reject(new E("api." + path + ": unreadable result")); return; } resolve(v); },
      fail: (m) => { reject(new E(m)); },
    });
  });
  const api = {};
  for (let i = 0; i < PATHS.length; i++) {
    const path = PATHS[i];
    const parts = path.split(".");
    let node = api;
    for (let j = 0; j < parts.length - 1; j++) {
      if (!node[parts[j]]) node[parts[j]] = {};
      node = node[parts[j]];
    }
    node[parts[parts.length - 1]] = (args) => call(path, args);
  }
  const deepFreeze = (o) => { const ks = keys(o); for (let i = 0; i < ks.length; i++) { const v = o[ks[i]]; if (v && typeof v === "object") deepFreeze(v); } return freeze(o); };
  deepFreeze(api);
  // Plans read time through api.time so dry runs can simulate it.
  const RealDate = Date, construct = Reflect.construct;
  const noClock = () => { throw new E("read the time with await api.time.now() and wait with await api.time.sleep({ seconds }); dry runs simulate time"); };
  const SafeDate = function Date(...a) { if (!new.target || a.length === 0) noClock(); return construct(RealDate, a, new.target); };
  SafeDate.prototype = RealDate.prototype;
  SafeDate.UTC = RealDate.UTC;
  SafeDate.parse = RealDate.parse;
  SafeDate.now = noClock;
  globalThis.Date = SafeDate;
  const show = (x) => { if (typeof x === "string") return x; try { return enc(x); } catch (e) { return Str(x); } };
  const console = freeze({ log: (...a) => { if (logs.length < 200) logs[logs.length] = a.map(show).join(" ").slice(0, 2000); } });
  const start = (plan) => {
    let p;
    try { p = plan(api, console); } catch (e) { state.error = Str(e && e.message || e); state.done = true; return; }
    P.resolve(p).then(
      (v) => { try { state.value = enc(v); state.ok = true; } catch (e) { state.error = "the plan returned something that is not plain data"; } state.done = true; },
      (e) => { state.error = Str(e && e.message || e); state.done = true; });
  };
  return { queue, logs, state, start };
})`;

const WORKER = `"use strict";
const { parentPort, workerData } = require("node:worker_threads");
const vm = require("node:vm");
const { code, paths, syncTimeoutMs } = workerData;
const BOOT = ${JSON.stringify(BOOT)};
const pending = new Map();
let boot, next = 0, finished = false;
const post = (m) => parentPort.postMessage(m);
function finish(forcedError) {
  if (finished) return;
  finished = true;
  let ok = false, value = "null", error = forcedError || "", logs = [];
  if (!forcedError) {
    try { ok = boot.state.ok === true; value = String(boot.state.value); error = String(boot.state.error); }
    catch (e) { ok = false; error = "the plan's result could not be read"; }
  }
  try { const l = boot.logs; for (let i = 0; i < l.length && i < 200; i++) logs.push(String(l[i]).slice(0, 2000)); } catch (e) {}
  post({ type: "done", ok, value, error, logs });
}
function drain() {
  if (finished) return;
  let q;
  try { q = boot.queue; } catch (e) { return finish("the plan broke its call queue"); }
  while (true) {
    let len;
    try { len = q.length; } catch (e) { return finish("the plan broke its call queue"); }
    if (next >= len) break;
    let item, id, path, payload, ok, fail;
    try { item = q[next]; id = item.id; path = item.path; payload = item.payload; ok = item.ok; fail = item.fail; } catch (e) { next++; continue; }
    next++;
    if (typeof id !== "number" || typeof path !== "string" || typeof payload !== "string" || typeof ok !== "function" || typeof fail !== "function") continue;
    pending.set(id, { ok, fail });
    post({ type: "call", id, path, payload });
  }
  let done = false;
  try { done = boot.state.done === true; } catch (e) {}
  if (done) finish();
}
parentPort.on("message", (m) => {
  if (!m || m.type !== "result") return;
  const p = pending.get(m.id);
  if (!p) return;
  pending.delete(m.id);
  try { if (m.ok) p.ok(String(m.value)); else p.fail(String(m.error)); } catch (e) {}
  setImmediate(drain);
});
try {
  const context = vm.createContext(Object.create(null), { codeGeneration: { strings: false, wasm: false } });
  const bootFn = new vm.Script(BOOT, { filename: "etherate-boot.js" }).runInContext(context, { timeout: syncTimeoutMs });
  boot = bootFn(JSON.stringify(paths));
  const plan = new vm.Script("(async function (api, console) {\\n\\"use strict\\";\\n" + code + "\\n})", { filename: "plan.js" })
    .runInContext(context, { timeout: syncTimeoutMs });
  boot.start(plan);
  setImmediate(drain);
} catch (e) {
  finish(e && e.message ? String(e.message) : "the plan could not start");
}
`;

export class SandboxExecutor implements Executor {
  constructor(private defaults: { timeoutMs?: number; memoryMb?: number } = {}) {}

  run(code: string, paths: string[], call: ToolCall, opts: RunOptions = {}): Promise<RunResult> {
    const timeoutMs = opts.timeoutMs ?? this.defaults.timeoutMs ?? 10_000;
    const memoryMb = this.defaults.memoryMb ?? 64;
    let js: string;
    try {
      js = toJs(code);
    } catch (e) {
      return Promise.reject(new PlanFailed(`the plan does not compile: ${(e as Error).message}`));
    }
    return new Promise<RunResult>((resolve, reject) => {
      let settled = false;
      const worker = new Worker(WORKER, {
        eval: true,
        env: {},
        workerData: { code: js, paths, syncTimeoutMs: Math.min(timeoutMs, 5_000) },
        resourceLimits: { maxOldGenerationSizeMb: memoryMb, maxYoungGenerationSizeMb: 16, stackSizeMb: 4 },
        stdout: true,
        stderr: true,
      });
      const end = (fn: () => void) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        void worker.terminate();
        fn();
      };
      const timer = setTimeout(() => end(() => reject(new PlanFailed(`the plan ran longer than ${timeoutMs} ms`))), timeoutMs);
      const stop = () => end(() => reject(new PlanFailed("stopped by the owner")));
      if (opts.signal?.aborted) stop();
      opts.signal?.addEventListener("abort", stop, { once: true });
      worker.on("message", (m: { type: string; [k: string]: unknown }) => {
        if (m.type === "call") {
          const id = m.id as number;
          let args: unknown;
          try {
            args = decode(m.payload as string);
          } catch {
            worker.postMessage({ type: "result", id, ok: false, error: "arguments could not be read" });
            return;
          }
          call(m.path as string, args).then(
            (value) => {
              if (settled) return;
              let text: string;
              try {
                text = encode(value);
              } catch {
                worker.postMessage({ type: "result", id, ok: false, error: `api.${m.path} returned unreadable data` });
                return;
              }
              worker.postMessage({ type: "result", id, ok: true, value: text });
            },
            (err: unknown) => {
              if (settled) return;
              worker.postMessage({ type: "result", id, ok: false, error: err instanceof Error ? err.message : String(err) });
            },
          );
        } else if (m.type === "done") {
          const logs = (m.logs as string[]) ?? [];
          end(() =>
            m.ok
              ? resolve({ value: decode(m.value as string), logs })
              : reject(new PlanFailed(String(m.error || "the plan failed"), logs)),
          );
        }
      });
      worker.on("error", (err) => end(() => reject(new PlanFailed(`the plan crashed: ${err.message}`))));
      worker.on("exit", (code) => end(() => reject(new PlanFailed(`the plan stopped unexpectedly (exit ${code})`))));
    });
  }
}
