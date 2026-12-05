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
  timeoutMs?: number;
}

export function openAiCompatible(cfg: ModelConfig): ChatModel {
  return async (messages, opts = {}) => {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), cfg.timeoutMs ?? 120_000);
    try {
      const res = await fetch(`${cfg.baseUrl.replace(/\/$/, "")}/chat/completions`, {
        method: "POST",
        signal: ctrl.signal,
        headers: { "content-type": "application/json", ...(cfg.apiKey ? { authorization: `Bearer ${cfg.apiKey}` } : {}) },
        body: JSON.stringify({
          model: cfg.model,
          messages,
          temperature: opts.temperature ?? 0.2,
          ...(opts.json ? { response_format: { type: "json_object" } } : {}),
        }),
      });
      if (!res.ok) {
        const detail = (await res.text().catch(() => "")).slice(0, 300);
        throw new Error(`${cfg.model} returned ${res.status}${detail ? `: ${detail}` : ""}`);
      }
      const body = (await res.json()) as { choices?: { message?: { content?: string } }[] };
      const text = body.choices?.[0]?.message?.content;
      if (typeof text !== "string") throw new Error(`${cfg.model} returned no message`);
      return text;
    } finally {
      clearTimeout(timer);
    }
  };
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
