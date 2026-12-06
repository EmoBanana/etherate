export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

/** Any chat model behind an OpenAI-style endpoint: Ollama, the Gemini API, OpenRouter and others. */
export type ChatModel = (messages: ChatMessage[], opts?: { json?: boolean; temperature?: number }) => Promise<string>;

export interface ModelConfig {
  baseUrl: string;
  model: string;
  apiKey?: string;
  /** Who made the model, e.g. "google" or "deepseek". Used to keep jurors independent. */
  family?: string;
  /** The whole call, retries and hedges included. Default 120 s. */
  timeoutMs?: number;
  /** Sent as reasoning_effort, e.g. "none" to stop a thinking model (Gemma 4 on Ollama) from reasoning at length. */
  reasoningEffort?: string;
  /** Sent as max_tokens. Reasoning counts against it: GonkaRouter's default of 3,072 can leave a thinking model no room to answer. */
  maxTokens?: number;
  /** Ask again this many times after a 429, a 5xx or a failed connection, within timeoutMs. */
  retries?: number;
  /** Send the request again if it has not answered after this many ms, and keep whichever answers first. */
  hedgeAfterMs?: number;
}

/** Rate limits, and gateways or upstreams that failed or timed out: worth asking again. */
const RETRY_STATUSES = new Set([429, 500, 502, 503, 504, 524]);

class ModelHttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export function openAiCompatible(cfg: ModelConfig): ChatModel {
  const timeoutMs = cfg.timeoutMs ?? 120_000;
  const headers: Record<string, string> = {
    "content-type": "application/json",
    ...(cfg.apiKey ? { authorization: `Bearer ${cfg.apiKey}` } : {}),
    // GonkaRouter otherwise answers with another model when the one asked for is busy; a juror must be the model it is listed as.
    ...(isGonkaRouter(cfg.baseUrl) ? { "x-gonka-no-fallback": "true" } : {}),
  };
  return async (messages, opts = {}) => {
    const body = JSON.stringify({
      model: cfg.model,
      messages,
      temperature: opts.temperature ?? 0.2,
      ...(opts.json ? { response_format: { type: "json_object" } } : {}),
      ...(cfg.reasoningEffort ? { reasoning_effort: cfg.reasoningEffort } : {}),
      ...(cfg.maxTokens ? { max_tokens: cfg.maxTokens } : {}),
    });
    const send = async (signal: AbortSignal): Promise<string> => {
      const res = await fetch(`${cfg.baseUrl.replace(/\/$/, "")}/chat/completions`, { method: "POST", signal, headers, body });
      if (!res.ok) {
        const detail = (await res.text().catch(() => "")).slice(0, 300);
        throw new ModelHttpError(res.status, `${cfg.model} returned ${res.status}${detail ? `: ${detail}` : ""}`);
      }
      const reply = (await res.json()) as { choices?: { message?: { content?: string } }[] };
      const text = reply.choices?.[0]?.message?.content;
      if (typeof text !== "string") throw new Error(`${cfg.model} returned no message`);
      return text;
    };
    const end = Date.now() + timeoutMs;
    for (let attempt = 0; ; attempt++) {
      try {
        return await hedged(send, cfg.hedgeAfterMs, end - Date.now());
      } catch (err) {
        if ((err as { name?: string } | null)?.name === "AbortError") throw new Error(`${cfg.model} did not answer within ${timeoutMs / 1000} s`);
        // TypeError: fetch could not connect. GonkaRouter asks callers to back off 30 to 60 s after a 429.
        const retryable = err instanceof ModelHttpError ? RETRY_STATUSES.has(err.status) : err instanceof TypeError;
        const wait = err instanceof ModelHttpError && err.status === 429 ? 30_000 : 250;
        if (!retryable || attempt >= (cfg.retries ?? 0) || wait >= end - Date.now()) throw err;
        await new Promise((resolve) => setTimeout(resolve, wait));
      }
    }
  };
}

/**
 * Send a request, and the same request again if the first has not answered
 * within hedgeAfterMs: the first answer wins and the other is cancelled. A
 * slow provider node then costs one extra request instead of the whole wait.
 * Fails once every request sent has failed, or when msLeft runs out.
 */
async function hedged(send: (signal: AbortSignal) => Promise<string>, hedgeAfterMs: number | undefined, msLeft: number): Promise<string> {
  const ctrl = new AbortController();
  const deadline = setTimeout(() => ctrl.abort(), Math.max(0, msLeft));
  try {
    if (!hedgeAfterMs || hedgeAfterMs >= msLeft) return await send(ctrl.signal);
    return await new Promise<string>((resolve, reject) => {
      let running = 0;
      let hedge: ReturnType<typeof setTimeout> | undefined;
      const go = () => {
        running++;
        send(ctrl.signal).then(
          (text) => {
            clearTimeout(hedge);
            resolve(text);
          },
          (err) => {
            // A first request that fails before the hedge is due fails at once, so the caller can retry.
            if (--running > 0) return;
            clearTimeout(hedge);
            reject(err);
          },
        );
      };
      go();
      hedge = setTimeout(go, hedgeAfterMs);
    });
  } finally {
    clearTimeout(deadline);
    ctrl.abort();
  }
}

function isGonkaRouter(baseUrl: string): boolean {
  try {
    return /(^|\.)gonkarouter\.io$/.test(new URL(baseUrl).hostname);
  } catch {
    return false;
  }
}

/** Read a model from environment variables with a common prefix, e.g. PLANNER_ or JUROR_1_. */
export function modelFromEnv(prefix: string, env: NodeJS.ProcessEnv = process.env): ModelConfig | null {
  const baseUrl = env[`${prefix}BASE_URL`];
  const model = env[`${prefix}MODEL`];
  if (!baseUrl || !model) return null;
  return {
    baseUrl,
    model,
    apiKey: env[`${prefix}API_KEY`] || undefined,
    family: env[`${prefix}FAMILY`] || undefined,
    timeoutMs: env[`${prefix}TIMEOUT_MS`] ? Number(env[`${prefix}TIMEOUT_MS`]) : undefined,
    reasoningEffort: env[`${prefix}REASONING_EFFORT`] || undefined,
    maxTokens: env[`${prefix}MAX_TOKENS`] ? Number(env[`${prefix}MAX_TOKENS`]) : undefined,
    retries: env[`${prefix}RETRIES`] ? Number(env[`${prefix}RETRIES`]) : undefined,
    hedgeAfterMs: env[`${prefix}HEDGE_AFTER_MS`] ? Number(env[`${prefix}HEDGE_AFTER_MS`]) : undefined,
  };
}

/** Try the primary model, and the fallback when the primary errors (offline, overloaded, timed out). */
export function withFallback(primary: ChatModel, fallback?: ChatModel): ChatModel {
  if (!fallback) return primary;
  return async (messages, opts) => {
    try {
      return await primary(messages, opts);
    } catch (err) {
      try {
        return await fallback(messages, opts);
      } catch (err2) {
        throw new Error(`${err instanceof Error ? err.message : String(err)}; fallback: ${err2 instanceof Error ? err2.message : String(err2)}`);
      }
    }
  };
}
