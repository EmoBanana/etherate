import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { privateKeyToAccount, generatePrivateKey } from "viem/accounts";
import { afterAll, describe, expect, it } from "vitest";
import { apiApp } from "../src/api/server.js";
import type { PreparedPayoutView, TreasuryView } from "../src/api/types.js";
import { paperBackend, TreasuryService, unconfiguredView } from "../src/blox/service.js";
import type { Runtime } from "../src/runtime.js";

const dir = mkdtempSync(join(tmpdir(), "etherate-treasury-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const wallet = privateKeyToAccount(generatePrivateKey());
/** What MetaMask does with eth_signTypedData_v4: sign the payload as given (numbers as strings). */
const signInWallet = (p: PreparedPayoutView) => {
  const { EIP712Domain: _domain, ...types } = p.typedData.types;
  return wallet.signTypedData({ domain: p.typedData.domain, types, primaryType: p.typedData.primaryType, message: p.typedData.message } as Parameters<typeof wallet.signTypedData>[0]);
};

describe("treasury service", () => {
  it("lets the owner's wallet sign payouts, refuses the agent alone and tokens outside the rule, and keeps every outcome", async () => {
    const appended: { type: string; data: Record<string, unknown> }[] = [];
    const t = new TreasuryService(paperBackend(), { file: join(dir, "a.json"), audit: { append: async (type, data) => appended.push({ type, data }) } });
    const before = await t.view();
    expect(before).toMatchObject({ configured: true, ownerSigns: "wallet", balance: "5 USDC", chain: { id: 84532 } });

    await expect(t.payout("signed")).rejects.toThrow("owner's signature");
    const agent = await t.payout("agent");
    expect(agent).toMatchObject({ kind: "agent", expected: "refused", ok: false, reason: "SignerNotAuthorized" });

    const p = await t.prepare("signed");
    expect(p.typedData.message).toMatchObject({ amount: "10000" });
    const allowed = await t.execute(p.id, await signInWallet(p));
    expect(allowed).toMatchObject({ kind: "signed", expected: "allowed", ok: true });
    await expect(t.execute(p.id, "0x00")).rejects.toThrow("expired or was already sent");

    const q = await t.prepare("token");
    const refused = await t.execute(q.id, await signInWallet(q));
    expect(refused).toMatchObject({ kind: "token", expected: "refused", ok: false, reason: "TargetNotWhitelisted" });

    const after = await t.view();
    expect(after.balance).toBe("4.99 USDC");
    expect(after.payouts.map((x) => x.kind)).toEqual(["token", "signed", "agent"]);
    expect(appended.map((a) => a.data.kind)).toEqual(["agent", "signed", "token"]);
    expect(appended[0]!.type).toBe("blox.payout");
  });

  it("says what to do when nothing is set up", () => {
    expect(unconfiguredView()).toMatchObject({ configured: false, policy: expect.any(Array) });
    expect(unconfiguredView().setup).toContain("BLOX_AGENT_KEY");
  });
});

describe("treasury API", () => {
  it("prepares a payout for the wallet, sends it with the signature, and guards it through a tunnel", async () => {
    const rt = { network: "hedera:testnet", config: {}, jobs: { list: () => [] }, warnings: [], treasury: new TreasuryService(paperBackend(), { file: join(dir, "b.json") }) } as unknown as Runtime;
    const server = apiApp(rt, { token: "s3cret" }).listen(0);
    await new Promise((r) => server.once("listening", r));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
      fetch(url + path, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
    try {
      const view = (await (await fetch(`${url}/treasury`)).json()) as TreasuryView;
      expect(view).toMatchObject({ configured: true, paper: true, ownerSigns: "wallet" });

      expect((await post("/treasury/payouts/prepare", { kind: "signed" }, { "x-forwarded-for": "203.0.113.7" })).status).toBe(401);
      const prepared = (await (await post("/treasury/payouts/prepare", { kind: "signed" })).json()) as PreparedPayoutView;
      const done = (await (await post(`/treasury/payouts/${prepared.id}/execute`, { signature: await signInWallet(prepared) })).json()) as { payout: { ok: boolean }; treasury: TreasuryView };
      expect(done.payout.ok).toBe(true);
      expect(done.treasury.payouts[0]?.kind).toBe("signed");

      const agent = await post("/treasury/payouts", { kind: "agent" });
      expect(((await agent.json()) as { payout: { ok: boolean; reason: string } }).payout).toMatchObject({ ok: false, reason: "SignerNotAuthorized" });
      expect((await post("/treasury/payouts", { kind: "signed" })).status).toBe(409);
      expect((await post("/treasury/payouts", { kind: "nope" })).status).toBe(400);
      expect((await post(`/treasury/payouts/${prepared.id}/execute`, { signature: "0x1234" })).status).toBe(404);
    } finally {
      server.close();
    }
  });

  it("answers when no treasury is set up", async () => {
    const rt = { network: "hedera:testnet", config: {}, jobs: { list: () => [] }, warnings: [] } as unknown as Runtime;
    const server = apiApp(rt).listen(0);
    await new Promise((r) => server.once("listening", r));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    try {
      expect(((await (await fetch(`${url}/treasury`)).json()) as TreasuryView).configured).toBe(false);
      const res = await fetch(`${url}/treasury/payouts/prepare`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ kind: "signed" }) });
      expect(res.status).toBe(409);
    } finally {
      server.close();
    }
  });
});
