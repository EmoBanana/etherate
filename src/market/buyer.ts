import { x402Client, x402HTTPClient } from "@x402/core/client";
import type { PaymentRequired, PaymentRequirements, SettleResponse } from "@x402/core/types";
import type { ClientHederaSigner } from "@x402/hedera";
import { ExactHederaScheme } from "@x402/hedera/exact/client";
import { assetById, type Network } from "../core/assets.js";

/** A seller's binding price, read from its HTTP 402 response before any money moves. */
export interface SellerQuote {
  url: string;
  network: Network;
  /** Symbol from the asset registry, or the raw token id if unknown. */
  asset: string;
  amount: bigint;
  payTo: string;
  requirements: PaymentRequirements;
  paymentRequired: PaymentRequired;
}

export class PaymentRefused extends Error {}

export interface HttpRequest {
  url: string;
  method: "GET" | "POST";
  body?: unknown;
}

function init(req: HttpRequest): RequestInit {
  return req.method === "GET"
    ? { method: "GET", headers: { accept: "application/json" } }
    : { method: "POST", headers: { "content-type": "application/json", accept: "application/json" }, body: JSON.stringify(req.body ?? {}) };
}

/**
 * The buying side of x402 on Hedera. `quote` asks without paying; `ask` pays
 * exactly that quote and nothing else, so a seller that changes its price or
 * pay-to account between the two is refused by the server's own checks.
 */
export class Buyer {
  private http: x402HTTPClient;

  constructor(
    private opts: { network: Network; signer: ClientHederaSigner; fetch?: typeof fetch; maxUsdPerPayment?: string },
  ) {
    const client = x402Client.fromConfig({
      schemes: [{ network: opts.network, client: new ExactHederaScheme(opts.signer) }],
      spendControls: { allowedAssets: true, maxAmountPerPayment: opts.maxUsdPerPayment ?? "$1" },
    });
    this.http = new x402HTTPClient(client);
  }

  private get fetch(): typeof fetch {
    return this.opts.fetch ?? fetch;
  }

  async quote(url: string): Promise<SellerQuote> {
    return this.quoteRequest({ url, method: "POST", body: { question: "" } });
  }

  /** The 402 quote for any HTTP request, made without paying. */
  async quoteRequest(req: HttpRequest): Promise<SellerQuote> {
    const url = req.url;
    const res = await this.fetch(url, init(req));
    if (res.status !== 402) throw new Error(`${url} did not ask for payment (status ${res.status})`);
    const body = await res.json().catch(() => undefined);
    const paymentRequired = this.http.getPaymentRequiredResponse((n) => res.headers.get(n), body);
    const requirements = paymentRequired.accepts.find((r) => r.scheme === "exact" && r.network === this.opts.network);
    if (!requirements) throw new Error(`${url} does not accept payment on ${this.opts.network}`);
    return {
      url,
      network: this.opts.network,
      asset: assetById(this.opts.network, requirements.asset)?.symbol ?? requirements.asset,
      amount: BigInt(requirements.amount),
      payTo: requirements.payTo,
      requirements,
      paymentRequired,
    };
  }

  /** Make the request again, paying exactly the quote. Returns the body as JSON when it is JSON. */
  async send(quote: SellerQuote, req: HttpRequest): Promise<{ status: number; body: unknown; settlement: SettleResponse | null }> {
    const payload = await this.http.createPaymentPayload({ ...quote.paymentRequired, accepts: [quote.requirements] });
    const base = init(req);
    const res = await this.fetch(req.url, { ...base, headers: { ...(base.headers as Record<string, string>), ...this.http.encodePaymentSignatureHeader(payload) } });
    if (res.status === 402) {
      const detail = await res.text().catch(() => "");
      throw new PaymentRefused(`${req.url} refused the payment${detail ? `: ${detail.slice(0, 300)}` : ""}`);
    }
    const text = await res.text().catch(() => "");
    if (!res.ok) throw new Error(`${req.url} failed (status ${res.status})${text ? `: ${text.slice(0, 300)}` : ""}`);
    let body: unknown = text;
    try {
      body = JSON.parse(text);
    } catch {
      /* not JSON: keep the text */
    }
    let settlement: SettleResponse | null = null;
    try {
      settlement = this.http.getPaymentSettleResponse((n) => res.headers.get(n));
    } catch {
      settlement = null;
    }
    return { status: res.status, body, settlement };
  }

  async ask(quote: SellerQuote, body: { question: string; input?: unknown }): Promise<{ answer: unknown; settlement: SettleResponse | null }> {
    const payload = await this.http.createPaymentPayload({ ...quote.paymentRequired, accepts: [quote.requirements] });
    const res = await this.fetch(quote.url, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json", ...this.http.encodePaymentSignatureHeader(payload) },
      body: JSON.stringify(body),
    });
    if (res.status === 402) {
      const detail = await res.text().catch(() => "");
      throw new PaymentRefused(`${quote.url} refused the payment${detail ? `: ${detail.slice(0, 300)}` : ""}`);
    }
    if (!res.ok) {
      const detail = await res.text().catch(() => "");
      throw new Error(`${quote.url} failed (status ${res.status})${detail ? `: ${detail.slice(0, 300)}` : ""}`);
    }
    const json = (await res.json()) as { answer?: unknown };
    let settlement: SettleResponse | null = null;
    try {
      settlement = this.http.getPaymentSettleResponse((n) => res.headers.get(n));
    } catch {
      settlement = null;
    }
    return { answer: json.answer, settlement };
  }
}
