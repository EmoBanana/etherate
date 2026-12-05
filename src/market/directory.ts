import { formatAmount } from "../core/assets.js";
import type { SellerManifest } from "./manifest.js";

export interface SellerEntry {
  name: string;
  url: string;
  online: boolean;
  manifest?: SellerManifest;
  error?: string;
}

/**
 * Where seller agents are found. Today a static list; the ENS step resolves
 * names to endpoints instead, with the same interface.
 */
export class SellerDirectory {
  private entries = new Map<string, SellerEntry>();

  constructor(
    list: { name: string; url: string }[],
    private f: typeof fetch = fetch,
  ) {
    for (const s of list) this.entries.set(s.name, { name: s.name, url: s.url.replace(/\/$/, ""), online: false });
  }

  /** Parse "name=url,name=url" (the SELLERS environment variable). */
  static parse(spec: string, f?: typeof fetch): SellerDirectory {
    const list = spec
      .split(",")
      .map((p) => p.trim())
      .filter(Boolean)
      .map((p) => {
        const i = p.indexOf("=");
        if (i < 1) throw new Error(`SELLERS entries look like name=url: ${p}`);
        return { name: p.slice(0, i).trim(), url: p.slice(i + 1).trim() };
      });
    return new SellerDirectory(list, f);
  }

  async refresh(): Promise<void> {
    await Promise.all(
      [...this.entries.values()].map(async (e) => {
        try {
          const res = await this.f(e.url, { headers: { accept: "application/json" } });
          if (!res.ok) throw new Error(`status ${res.status}`);
          e.manifest = (await res.json()) as SellerManifest;
          e.online = true;
          e.error = undefined;
        } catch (err) {
          e.online = false;
          e.error = err instanceof Error ? err.message : String(err);
        }
      }),
    );
  }

  get(name: string): SellerEntry {
    const e = this.entries.get(name);
    if (!e) throw new Error(`unknown seller ${name}; known sellers: ${[...this.entries.keys()].join(", ") || "none"}`);
    return e;
  }

  list(): SellerEntry[] {
    return [...this.entries.values()];
  }

  askUrl(name: string): string {
    return `${this.get(name).url}/ask`;
  }

  /** A seller's name for an account that receives its fees, if known. */
  nameOf(payTo: string): string | undefined {
    return this.list().find((e) => e.manifest?.price.payTo === payTo)?.name;
  }

  /** What the planner is told about the market. */
  describe(): string {
    const online = this.list().filter((e) => e.online && e.manifest);
    if (online.length === 0) return "No seller agents are available right now.";
    return [
      "Seller agents you can ask with api.agents.ask({ seller, question, input }). Each answer costs the fee shown, paid only if the seller answers:",
      ...online.map((e) => {
        const m = e.manifest!;
        let fee = `${m.price.amount} units of ${m.price.asset}`;
        try {
          fee = formatAmount(m.price.asset, BigInt(m.price.amount));
        } catch {
          /* unknown asset: show raw units */
        }
        return `- ${m.name}: ${m.service} Fee: ${fee}.\n  input: ${m.input}\n  answer: ${m.output}`;
      }),
    ].join("\n");
  }
}
