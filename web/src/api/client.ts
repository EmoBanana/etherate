import { API_TOKEN, API_URL } from "../lib/env";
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

async function call<T>(path: string, { method = "GET", body, guarded = false }: Options = {}): Promise<T> {
  const headers: Record<string, string> = {};
  if (body !== undefined) headers["content-type"] = "application/json";
  if (guarded && API_TOKEN) headers.authorization = `Bearer ${API_TOKEN}`;
  let res: Response;
  try {
    res = await fetch(`${API_URL}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  } catch {
    throw new ApiError(0, `Can't reach the Etherate API at ${API_URL || window.location.origin}. Start the backend with npm run paper or npm start.`);
  }
  const text = await res.text();
  let data: unknown;
  try {
    data = text ? JSON.parse(text) : undefined;
  } catch {
    data = undefined;
  }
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
