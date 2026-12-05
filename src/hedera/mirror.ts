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

  /**
   * Simulate a contract call for free (eth_call semantics). `value` is in
   * tinybars; `from` must be the caller's EVM address (its alias, when it has
   * one). With `estimate`, the result is the gas estimate.
   */
  async call(to: `0x${string}`, data: `0x${string}`, opts: { from?: `0x${string}`; value?: bigint; estimate?: boolean } = {}): Promise<`0x${string}`> {
    const body: Record<string, unknown> = { block: "latest", to, data, estimate: opts.estimate ?? false };
    if (opts.from) body.from = opts.from;
    if (opts.value && opts.value > 0n) body.value = Number(opts.value);
    const res = await this.f(`${this.baseUrl}/api/v1/contracts/call`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify(body),
    });
    const out = (await res.json().catch(() => ({}))) as { result?: string; _status?: { messages?: { message?: string; detail?: string }[] } };
    if (!res.ok || typeof out.result !== "string") {
      const msg = out._status?.messages?.map((m) => m.detail || m.message).join("; ");
      throw new Error(`contract call to ${to} failed (${res.status})${msg ? `: ${msg}` : ""}`);
    }
    return out.result as `0x${string}`;
  }

  /** An account's EVM address: its alias when it has one (ECDSA accounts), else the long-zero form. */
  async evmAddress(accountId: string): Promise<`0x${string}`> {
    const a = await this.get<{ evm_address?: string | null }>(`/api/v1/accounts/${accountId}`);
    const evm = a.evm_address;
    if (evm && /^0x[0-9a-fA-F]{40}$/.test(evm)) return evm.toLowerCase() as `0x${string}`;
    const { entityToEvm } = await import("./ids.js");
    return entityToEvm(accountId);
  }
}
