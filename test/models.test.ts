import { afterEach, describe, expect, it, vi } from "vitest";
import { openAiCompatible } from "../src/agent/models.js";

type Reply = (url: string | URL | Request, init?: RequestInit) => Promise<Response>;

const hi = [{ role: "user" as const, content: "hi" }];
const ok =
  (content: string): Reply =>
  async () =>
    new Response(JSON.stringify({ choices: [{ message: { content } }] }));
const failing =
  (status: number): Reply =>
  async () =>
    new Response("upstream failed", { status });
/** A request that never answers until it is cancelled. */
const slow: Reply = (_url, init) =>
  new Promise((_resolve, reject) => init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError"))));

/** Stub fetch with one reply per call; the last reply repeats. */
function stubFetch(...replies: Reply[]) {
  let n = 0;
  const fetch = vi.fn((url: string | URL | Request, init?: RequestInit) => replies[Math.min(n++, replies.length - 1)]!(url, init));
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("openAiCompatible", () => {
  it("pins the model on GonkaRouter and sends max_tokens and reasoning_effort", async () => {
    const fetch = stubFetch(ok("fine"));
    const chat = openAiCompatible({ baseUrl: "https://api.gonkarouter.io/v1", model: "m", apiKey: "k", maxTokens: 4096, reasoningEffort: "low" });
    expect(await chat(hi)).toBe("fine");
    const [url, init] = fetch.mock.calls[0]!;
    expect(url).toBe("https://api.gonkarouter.io/v1/chat/completions");
    expect(init?.headers).toMatchObject({ "x-gonka-no-fallback": "true", authorization: "Bearer k" });
    expect(JSON.parse(String(init?.body))).toMatchObject({ model: "m", max_tokens: 4096, reasoning_effort: "low" });
  });

  it("sends neither the pin nor the extra fields to other endpoints", async () => {
    const fetch = stubFetch(ok("fine"));
    await openAiCompatible({ baseUrl: "http://localhost:11434/v1", model: "m" })(hi);
    const init = fetch.mock.calls[0]![1];
    expect(init?.headers).not.toHaveProperty("x-gonka-no-fallback");
    expect(JSON.parse(String(init?.body))).not.toHaveProperty("max_tokens");
  });

  it("asks again after a 502, but not after a 400", async () => {
    const retried = stubFetch(failing(502), ok("fine"));
    expect(await openAiCompatible({ baseUrl: "http://x/v1", model: "m", retries: 1 })(hi)).toBe("fine");
    expect(retried).toHaveBeenCalledTimes(2);
    const refused = stubFetch(failing(400), ok("fine"));
    await expect(openAiCompatible({ baseUrl: "http://x/v1", model: "m", retries: 1 })(hi)).rejects.toThrow(/returned 400/);
    expect(refused).toHaveBeenCalledTimes(1);
  });

  it("sends a slow request again, keeps the first answer and cancels the other", async () => {
    const fetch = stubFetch(slow, ok("second"));
    expect(await openAiCompatible({ baseUrl: "http://x/v1", model: "m", hedgeAfterMs: 20, timeoutMs: 5_000 })(hi)).toBe("second");
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(fetch.mock.calls[0]![1]?.signal?.aborted).toBe(true);
  });

  it("gives up at its deadline, hedges and retries included", async () => {
    stubFetch(slow);
    await expect(openAiCompatible({ baseUrl: "http://x/v1", model: "m", hedgeAfterMs: 10, retries: 2, timeoutMs: 50 })(hi)).rejects.toThrow(/did not answer within 0.05 s/);
  });
});
