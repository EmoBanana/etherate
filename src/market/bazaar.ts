import { assetById, formatAmount, type Network } from "../core/assets.js";
import { fromScenario } from "../core/toolset.js";
import type { Effect, Tool } from "../core/types.js";
import { hashscan } from "../hedera/ids.js";
import type { Buyer, HttpRequest } from "./buyer.js";
import type { Purchase } from "./tools.js";

/** A paid HTTP resource another team listed with an x402 facilitator's Bazaar. */
export interface BazaarItem {
  /** URL, possibly with :param segments. */
  resource: string;
  method: "GET" | "POST";
  name: string;
  description: string;
  payTo: string;
  /** Asset symbol when known (HBAR, USDC), else the token id. */
  asset: string;
  amount: bigint;
  pathParams: string[];
  /** Query parameters the resource documents, with their descriptions or allowed values. */
  queryParams: Record<string, string>;
  /** For POST resources: the example request body the listing gives. */
  bodyExample?: unknown;
  example?: unknown;
}

const obj = (x: unknown): Record<string, unknown> => (x && typeof x === "object" ? (x as Record<string, unknown>) : {});

/** What a resource's schema says about one parameter, in a few words. */
function describeParam(p: unknown): string {
  const o = obj(p);
  if (Array.isArray(o.enum)) return `one of ${o.enum.map(String).join(", ")}`;
  return String(o.description ?? o.type ?? "");
}

/** Parse one Bazaar item; null if it cannot be paid on `network` with an asset we can account for. */
export function parseBazaarItem(raw: unknown, network: Network): BazaarItem | null {
  const item = obj(raw);
  const accepts = Array.isArray(item.accepts) ? item.accepts.map(obj) : [];
  const a = accepts.find((x) => x.scheme === "exact" && x.network === network);
  if (!a || typeof item.resource !== "string" || typeof a.payTo !== "string") return null;
  const known = assetById(network, String(a.asset));
  if (!known) return null;
  let amount: bigint;
  try {
    amount = BigInt(String(a.amount));
  } catch {
    return null;
  }
  const bazaar = obj(obj(item.extensions).bazaar);
  const info = obj(bazaar.info);
  const input = obj(info.input);
  const schemaInput = obj(obj(obj(obj(bazaar.schema).properties).input).properties);
  const queryProps = obj(obj(schemaInput.queryParams).properties);
  const queryParams: Record<string, string> = {};
  for (const [k, v] of Object.entries(queryProps)) queryParams[k] = describeParam(v);
  for (const k of Object.keys(obj(input.queryParams))) queryParams[k] ??= "";
  const pathParams = [...String(item.resource).matchAll(/:([A-Za-z_][A-Za-z0-9_]*)/g)].map((m) => m[1]!);
  let host = item.resource;
  try {
    host = new URL(String(item.resource).replace(/:([A-Za-z_]\w*)/g, "x")).host;
  } catch {
    /* keep the raw resource */
  }
  return {
    resource: String(item.resource),
    method: String(input.method ?? "GET").toUpperCase() === "POST" ? "POST" : "GET",
    name: String(item.serviceName ?? host),
    description: String(item.description ?? "").slice(0, 300),
    payTo: a.payTo,
    asset: known.symbol,
    amount,
    pathParams,
    queryParams,
    ...(input.body !== undefined ? { bodyExample: input.body } : {}),
    ...(obj(info.output).example !== undefined ? { example: obj(info.output).example } : {}),
  };
}

/**
 * The facilitator's Bazaar: paid resources other agents listed. Only those
 * payable on our network, in an asset we account for, and under a sane price.
 */
export async function discoverBazaar(args: { facilitatorUrl: string; network: Network; f?: typeof fetch; maxPrice?: Record<string, bigint>; exclude?: string[] }): Promise<BazaarItem[]> {
  const f = args.f ?? fetch;
  const items: unknown[] = [];
  for (let offset = 0; offset < 500; ) {
    const res = await f(`${args.facilitatorUrl.replace(/\/$/, "")}/discovery/resources?limit=50&offset=${offset}`, { headers: { accept: "application/json" } });
    if (!res.ok) throw new Error(`bazaar returned ${res.status}`);
    const body = obj(await res.json());
    const page = Array.isArray(body.items) ? body.items : [];
    items.push(...page);
    const total = Number(obj(body.pagination).total ?? 0);
    offset += page.length;
    if (page.length === 0 || !total || offset >= total) break;
  }
  const max = args.maxPrice ?? { HBAR: 10n * 10n ** 8n, USDC: 1_000_000n };
  const seen = new Set<string>();
  const out: BazaarItem[] = [];
  for (const raw of items) {
    if (!callableFromHere(raw)) continue;
    const it = parseBazaarItem(raw, args.network);
    if (!it || seen.has(it.resource)) continue;
    if (max[it.asset] !== undefined && it.amount > max[it.asset]!) continue;
    if (args.exclude?.some((u) => it.resource.startsWith(u))) continue;
    seen.add(it.resource);
    out.push(it);
  }
  return out;
}

/** Plain JSON over public HTTPS: sealed (octet-stream) and local listings cannot be called from here. */
function callableFromHere(raw: unknown): boolean {
  const item = obj(raw);
  if (typeof item.resource !== "string" || !/^https:\/\//.test(item.resource) || /\/\/(localhost|127\.0\.0\.1)\b/.test(item.resource)) return false;
  return typeof item.mimeType !== "string" || /json/.test(item.mimeType);
}

/** The request a call makes: path params filled in, the rest as query (GET) or body (POST). */
export function buildRequest(item: BazaarItem, params: Record<string, unknown> = {}, body?: unknown): HttpRequest {
  let url = item.resource;
  for (const p of item.pathParams) {
    const v = params[p];
    if (v === undefined || v === null || v === "") throw new Error(`${item.name} needs ${p}`);
    url = url.replace(`:${p}`, encodeURIComponent(String(v)));
  }
  const rest = Object.entries(params).filter(([k, v]) => !item.pathParams.includes(k) && v !== undefined && v !== null);
  if (item.method === "GET" && rest.length) {
    const q = new URLSearchParams(rest.map(([k, v]) => [k, String(v)]));
    url += (url.includes("?") ? "&" : "?") + q.toString();
  }
  return item.method === "GET" ? { url, method: "GET" } : { url, method: "POST", body: body ?? Object.fromEntries(rest) };
}

interface CallArgs {
  resource: string;
  params?: Record<string, unknown>;
  body?: unknown;
}

const priceOf = (it: { asset: string; amount: bigint }) => {
  try {
    return formatAmount(it.asset, it.amount);
  } catch {
    return `${it.amount} ${it.asset} units`;
  }
};

/** What the planner sees of one Bazaar item. */
export function bazaarListing(items: BazaarItem[]) {
  return items.map((i) => ({
    resource: i.resource,
    method: i.method,
    name: i.name,
    description: i.description,
    price: priceOf(i),
    params: [...i.pathParams.map((p) => `${p} (in the path, required)`), ...Object.entries(i.queryParams).map(([k, d]) => (d ? `${k}: ${d}` : k))],
    ...(i.bodyExample !== undefined ? { body: i.bodyExample } : {}),
    example: i.example,
  }));
}

/**
 * Buy from sellers listed in the x402 Bazaar: other teams' agents, found at
 * plan time. A call pays the resource's own 402 quote, and only if it answers.
 */
export function bazaarTools(opts: { listing: () => BazaarItem[]; buyer?: Buyer; onPurchase?: (p: Purchase) => void }): Tool[] {
  const find = (resource: unknown) => {
    const it = opts.listing().find((i) => i.resource === resource);
    if (!it) throw new Error(`${String(resource)} is not in the Bazaar listing; use api.bazaar.list({}) to see what is`);
    return it;
  };
  const list: Tool<unknown, ReturnType<typeof bazaarListing>> = {
    name: "bazaar.list",
    kind: "read",
    description: "Paid services other agents listed in the x402 Bazaar on this network, with price, parameters and an example answer.",
    input: "{}",
    output: "{ resource: string; method: string; name: string; description: string; price: string; params: string[]; body?: any; example?: any }[]",
    dry: (_a, ctx) => fromScenario<ReturnType<typeof bazaarListing>>(ctx.scenario, "bazaar.list", {}, ctx.clock),
    live: async () => bazaarListing(opts.listing()),
  };
  const call: Tool<CallArgs, unknown> = {
    name: "bazaar.call",
    kind: "write",
    description: "Call a Bazaar service and pay its price, only if it answers. params fill path parameters, then the query (GET) or body (POST).",
    input: "{ resource: string; params?: object; body?: object }",
    output: "any",
    dry: (a, ctx) => {
      const s = fromScenario<{ quote: { payTo: string; asset: string; amount: bigint }; name: string; answer: unknown }>(ctx.scenario, "bazaar.call", a, ctx.clock);
      ctx.record({ tool: "bazaar.call", out: [{ asset: s.quote.asset, amount: s.quote.amount, to: s.quote.payTo }], in: [], label: `buy from ${s.name} (${priceOf(s.quote)})` });
      return s.answer;
    },
    live: async (a, ctx) => {
      if (!opts.buyer) throw new Error("no x402 buyer is configured for live runs");
      const it = find(a?.resource);
      const req = buildRequest(it, a?.params ?? {}, a?.body);
      const quote = await opts.buyer.quoteRequest(req);
      const effect: Effect = { tool: "bazaar.call", out: [{ asset: quote.asset, amount: quote.amount, to: quote.payTo }], in: [], label: `buy from ${it.name} (${priceOf(quote)})` };
      ctx.admit(effect);
      const { body, settlement } = await opts.buyer.send(quote, req);
      const txId = settlement?.transaction || undefined;
      ctx.note({ label: effect.label, txId, link: txId ? hashscan(quote.network, "transaction", txId) : undefined });
      opts.onPurchase?.({ seller: it.name, question: req.url, input: a?.params, quote, answer: body, settlement });
      return body;
    },
  };
  return [list, call];
}

/** Scenario data for the Bazaar tools: the listing, and each call's quote and example answer. */
export function bazaarScenario(items: BazaarItem[]) {
  return {
    "bazaar.list": () => bazaarListing(items),
    "bazaar.call": (a: CallArgs) => {
      const it = items.find((i) => i.resource === a?.resource);
      if (!it) throw new Error(`${String(a?.resource)} is not in the Bazaar listing`);
      buildRequest(it, a?.params ?? {}, a?.body);
      return { quote: { payTo: it.payTo, asset: it.asset, amount: it.amount }, name: it.name, answer: it.example ?? {} };
    },
  };
}
