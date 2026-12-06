import { API_ORIGIN, API_TOKEN, API_URL } from "../lib/env";
import type { ConfigView, JobView, PayoutView, PreparedPayoutView, SellerView, StatsView, TreasuryView } from "./types";

/** An error from the API, with its message exactly as the backend wrote it. `status` 0 means unreachable. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

type Options = { method?: "GET" | "POST"; body?: unknown; guarded?: boolean };

/** No Etherate server answered: it is down, or a static host (or a tunnel's warning page) answered instead. */
const unreachable = () =>
  new ApiError(0, `Can't reach the Etherate server at ${API_ORIGIN}; it may be offline. To run your own from the repo: npm run paper (no keys needed) or npm start.`);

async function call<T>(path: string, { method = "GET", body, guarded = false }: Options = {}): Promise<T> {
  // A free ngrok tunnel answers browsers with a warning page unless asked not to.
  const headers: Record<string, string> = { "ngrok-skip-browser-warning": "1" };
  if (body !== undefined) headers["content-type"] = "application/json";
  if (guarded && API_TOKEN) headers.authorization = `Bearer ${API_TOKEN}`;
  let res: Response;
  try {
    res = await fetch(`${API_URL}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  } catch {
    throw unreachable();
  }
  const text = await res.text();
  let data: unknown;
  try {
    data = text ? JSON.parse(text) : undefined;
  } catch {
    data = undefined;
  }
  // The API always answers in JSON; a page instead means something else answered.
  if (res.ok && text && data === undefined) throw unreachable();
  if (!res.ok) {
    const message =
      data && typeof data === "object" && typeof (data as { error?: unknown }).error === "string"
        ? (data as { error: string }).error
        : `${res.status} ${res.statusText}`.trim();
    throw new ApiError(res.status, message);
  }
  return data as T;
}

const job = (id: string) => `/jobs/${encodeURIComponent(id)}`;

export const api = {
  health: () => call<{ ok: boolean; network: string; time: string }>("/health"),
  config: () => call<ConfigView>("/config"),
  sellers: () => call<SellerView[]>("/sellers"),
  stats: () => call<StatsView>("/stats"),
  jobs: () => call<JobView[]>("/jobs"),
  job: (id: string) => call<JobView>(job(id)),
  createJob: (body: { goal: string; planCheck: boolean; workCheck: boolean }) => call<JobView>("/jobs", { method: "POST", body, guarded: true }),
  sign: (id: string, signature: string) => call<JobView>(`${job(id)}/sign`, { method: "POST", body: { signature } }),
  cancel: (id: string) => call<JobView>(`${job(id)}/cancel`, { method: "POST", guarded: true }),
  eventsUrl: (id: string) => `${API_URL}${job(id)}/events`,
  treasury: () => call<TreasuryView>("/treasury"),
  /** A payout signed on the server: the agent's own attempt, or the owner's when the server holds the owner's test key. */
  treasuryPayout: (kind: PayoutView["kind"]) => call<{ payout: PayoutView; treasury: TreasuryView }>("/treasury/payouts", { method: "POST", body: { kind }, guarded: true }),
  /** An owner payout for the owner's wallet to sign. */
  prepareTreasuryPayout: (kind: PreparedPayoutView["kind"]) => call<PreparedPayoutView>("/treasury/payouts/prepare", { method: "POST", body: { kind }, guarded: true }),
  executeTreasuryPayout: (id: string, signature: string) =>
    call<{ payout: PayoutView; treasury: TreasuryView }>(`/treasury/payouts/${encodeURIComponent(id)}/execute`, { method: "POST", body: { signature }, guarded: true }),
};

export const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));
