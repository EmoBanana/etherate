import type { FacilitatorClient } from "@x402/core/server";
import type { PaymentPayload, PaymentRequirements } from "@x402/core/types";
import type { ClientHederaSigner } from "@x402/hedera";
import type { AddressInfo } from "node:net";
import type { Express } from "express";

/** Stands in for a real facilitator: accepts every payment and records what it saw. */
export class FakeFacilitator implements FacilitatorClient {
  verified: PaymentRequirements[] = [];
  settled: PaymentRequirements[] = [];
  async getSupported() {
    return {
      kinds: [{ x402Version: 2, scheme: "exact", network: "hedera:testnet" as const, extra: { feePayer: "0.0.9999" } }],
      extensions: [],
      signers: {},
    };
  }
  async verify(_p: PaymentPayload, r: PaymentRequirements) {
    this.verified.push(r);
    return { isValid: true, payer: "0.0.7777" };
  }
  async settle(_p: PaymentPayload, r: PaymentRequirements) {
    this.settled.push(r);
    return { success: true, transaction: `0.0.9999@1700000000.00000000${this.settled.length}`, network: "hedera:testnet" as const, payer: "0.0.7777" };
  }
}

/** Signs nothing: returns a placeholder transaction the fake facilitator accepts. */
export const fakeSigner: ClientHederaSigner = {
  accountId: "0.0.7777",
  createPartiallySignedTransferTransaction: async (r) => Buffer.from(JSON.stringify({ to: r.payTo, amount: r.amount })).toString("base64"),
};

export async function listen(app: Express): Promise<{ url: string; close: () => Promise<void> }> {
  const server = app.listen(0);
  await new Promise<void>((r) => server.once("listening", () => r()));
  const { port } = server.address() as AddressInfo;
  return { url: `http://127.0.0.1:${port}`, close: () => new Promise((r) => server.close(() => r())) };
}
