import type { Network } from "../core/assets.js";

export const MIRROR: Record<Network, string> = {
  "hedera:testnet": "https://testnet.mirrornode.hedera.com",
  "hedera:mainnet": "https://mainnet.mirrornode.hedera.com",
};

export class MirrorNode {
  constructor(
    readonly baseUrl: string,
    private f: typeof fetch = fetch,
  ) {}

  static for(network: Network, f?: typeof fetch): MirrorNode {
    return new MirrorNode(process.env.MIRROR_NODE_URL || MIRROR[network], f);
  }

  async get<T>(path: string): Promise<T> {
    const res = await this.f(`${this.baseUrl}${path}`, { headers: { accept: "application/json" } });
    if (!res.ok) throw new Error(`mirror node ${path} returned ${res.status}`);
    return (await res.json()) as T;
  }

  /** Simulate a contract call for free (eth_call semantics). */
  async call(to: `0x${string}`, data: `0x${string}`): Promise<`0x${string}`> {
    const res = await this.f(`${this.baseUrl}/api/v1/contracts/call`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ block: "latest", to, data, estimate: false }),
    });
    const body = (await res.json().catch(() => ({}))) as { result?: string; _status?: { messages?: { message?: string; detail?: string }[] } };
    if (!res.ok || typeof body.result !== "string") {
      const msg = body._status?.messages?.map((m) => m.detail || m.message).join("; ");
      throw new Error(`contract call to ${to} failed (${res.status})${msg ? `: ${msg}` : ""}`);
    }
    return body.result as `0x${string}`;
  }
}
