import { x402ResourceServer, type FacilitatorClient } from "@x402/core/server";
import { paymentMiddleware } from "@x402/express";
import { ExactHederaScheme } from "@x402/hedera/exact/server";
import express, { type Express } from "express";
import { assetInfo, type Network } from "../core/assets.js";
import type { SellerManifest } from "./manifest.js";

export interface SellerSpec {
  name: string;
  service: string;
  network: Network;
  /** Hedera account that receives payment, e.g. "0.0.5005". */
  payTo: string;
  price: { asset: string; amount: bigint };
  input: string;
  output: string;
  measurable: boolean;
  /** A typical answer, published in the manifest so buyers can simulate this seller. */
  example?: unknown;
  /** Take payment into this escrow account; `payTo` is then the beneficiary paid at settlement. */
  escrow?: string;
  /** The price right now, if it can change between quotes (smallest units of `price.asset`). */
  priceNow?: () => bigint;
  /** Produce the answer. Throwing (or any error) means the buyer is not charged. */
  answer(question: string, input: unknown): Promise<unknown>;
}

export function manifestOf(spec: SellerSpec): SellerManifest {
  const tokenId = assetInfo(spec.price.asset).ids[spec.network];
  if (!tokenId) throw new Error(`${spec.price.asset} has no token id on ${spec.network}`);
  return {
    name: spec.name,
    service: spec.service,
    network: spec.network,
    price: { asset: spec.price.asset, amount: spec.price.amount.toString(), tokenId, payTo: spec.payTo },
    input: spec.input,
    output: spec.output,
    measurable: spec.measurable,
    ...(spec.example === undefined ? {} : { example: spec.example }),
    ...(spec.escrow
      ? {
          price: { asset: spec.price.asset, amount: spec.price.amount.toString(), tokenId, payTo: spec.escrow },
          settlement: {
            mode: "escrow" as const,
            escrow: spec.escrow,
            beneficiary: spec.payTo,
            terms: "The fee is held in escrow and paid by quality when the job settles: measurable answers by their score against the market, others by the jury's work check. All sellers of a job are paid in one transfer.",
          },
        }
      : {}),
  };
}

/**
 * A seller agent as an x402 service. GET / is a free manifest; POST /ask
 * answers once paid. The default x402 flow verifies the payment, runs the
 * handler, and settles only if the handler succeeded, so a failed answer
 * costs the buyer nothing.
 */
export function sellerApp(spec: SellerSpec, facilitator: FacilitatorClient): Express {
  const manifest = manifestOf(spec);
  const server = new x402ResourceServer(facilitator).register(spec.network, new ExactHederaScheme());
  const routes = {
    "POST /ask": {
      accepts: {
        scheme: "exact",
        network: spec.network,
        payTo: manifest.price.payTo,
        price: spec.priceNow
          ? () => ({ amount: spec.priceNow!().toString(), asset: manifest.price.tokenId })
          : { amount: manifest.price.amount, asset: manifest.price.tokenId },
        maxTimeoutSeconds: 180,
      },
      description: spec.service,
      mimeType: "application/json",
    },
  };
  const app = express();
  app.disable("x-powered-by");
  app.use(express.json({ limit: "64kb" }));
  app.get("/", (_req, res) => {
    res.json(manifest);
  });
  app.use(paymentMiddleware(routes, server));
  app.post("/ask", async (req, res) => {
    const body = (req.body ?? {}) as { question?: unknown; input?: unknown };
    const question = typeof body.question === "string" ? body.question.slice(0, 2_000) : "";
    try {
      const answer = await spec.answer(question, body.input);
      res.json({ seller: spec.name, answer });
    } catch (err) {
      res.status(502).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });
  return app;
}
