import type { AmountView, CardView, JobView, PurchaseView, SellerView, SettlementView, TradeView, VerdictView } from "../api/types.js";
import type { Settlement } from "../market/escrow.js";
import { formatAmount, type Network } from "../core/assets.js";
import { duration } from "../core/card.js";
import type { Asset, Card } from "../core/types.js";
import { hashscan } from "../hedera/ids.js";
import type { Verdict } from "../jury/jury.js";
import type { SellerDirectory } from "../market/directory.js";
import type { TrackRecord } from "../market/track.js";
import type { Job } from "./service.js";

export function amountView(asset: Asset, amount: bigint): AmountView {
  let display = `${amount} ${asset} units`;
  try {
    display = formatAmount(asset, amount);
  } catch {
    /* unknown asset */
  }
  return { asset, amount: amount.toString(), display };
}

const amounts = (m: Record<Asset, bigint>) =>
  Object.entries(m)
    .filter(([, v]) => v > 0n)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([a, v]) => amountView(a, v));

export function cardView(card: Card, lines: string[], name: (id: string) => string): CardView {
  return {
    lines,
    maxOut: amounts(card.maxOut),
    minIn: amounts(card.minIn),
    recipients: Object.keys(card.recipients)
      .sort()
      .map((id) => ({ id, name: name(id), caps: amounts(card.recipients[id]!) })),
    scenarios: card.scenarios,
    ...(card.maxDurationMs ? { maxDuration: duration(card.maxDurationMs) } : {}),
  };
}

export function verdictView(v: Verdict): VerdictView {
  return {
    kind: v.kind,
    subject: v.subject,
    outcome: v.outcome,
    summary: v.summary,
    seats: v.seats.map((s) => ({
      seat: s.seat,
      family: s.family,
      model: s.model,
      status: s.status,
      ...(s.vote ? { verdict: s.vote.verdict, confidence: s.vote.confidence, reason: s.vote.reason } : {}),
      ...(s.commit ? { commit: s.commit } : {}),
      ...(s.error ? { error: s.error } : {}),
    })),
  };
}

export function settlementView(s: Settlement, network: Network): SettlementView {
  const list = (m: Record<string, bigint> | undefined) => (m ? amounts(m) : []);
  return {
    status: s.status,
    settleAfter: new Date(s.settleAfter).toISOString(),
    escrow: s.escrow,
    deposits: s.deposits.map((d) => ({
      seller: d.seller,
      paid: amountView(d.asset, d.amount),
      measurable: d.measurable,
      ...(d.txId ? { txId: d.txId, link: hashscan(network, "transaction", d.txId) } : {}),
    })),
    payouts: (s.plan?.payouts ?? []).map((p) => ({ seller: p.seller, to: p.to, paid: amountView(p.asset, p.amount), quality: p.quality, why: p.why })),
    fee: list(s.plan?.fee),
    refund: list(s.plan?.refund),
    ...(s.txId ? { txId: s.txId, link: hashscan(network, "transaction", s.txId) } : {}),
    ...(s.settledAt ? { settledAt: new Date(s.settledAt).toISOString() } : {}),
    ...(s.error ? { error: s.error } : {}),
  };
}

/** Plain JSON for the API: bigint becomes strings, internals stay out. */
export function jobView(job: Job, ctx: { network: Network; name: (id: string) => string; settlement?: Settlement }): JobView {
  const run = job.run;
  const trades: TradeView[] =
    run?.trades.map((t) => ({
      at: t.at,
      sold: amountView(t.sell, t.sold),
      bought: amountView(t.buy, t.bought),
      txId: t.txId,
      // Paper trades never reached a chain, so there is nothing to link to.
      link: t.txId.startsWith("paper-") ? "" : hashscan(ctx.network, "transaction", t.txId),
    })) ?? [];
  const purchases: PurchaseView[] =
    run?.purchases.map((p) => {
      const tx = p.settlement?.transaction || undefined;
      return {
        at: p.at,
        seller: p.seller,
        question: p.question,
        paid: amountView(p.quote.asset, p.quote.amount),
        ...(tx ? { txId: tx, link: hashscan(ctx.network, "transaction", tx) } : {}),
        measurable: p.measurable,
        answer: p.answer,
      };
    }) ?? [];
  return {
    id: job.id,
    goal: job.goal,
    status: job.status,
    createdAt: job.createdAt,
    updatedAt: job.updatedAt,
    options: job.options,
    attempts: job.attempts.map((a) => ({ n: a.n, accepted: a.accepted, ...(a.reason ? { reason: a.reason } : {}) })),
    ...(job.code && job.card ? { plan: { code: job.code, hash: job.card.planHash } } : {}),
    ...(job.card && job.cardLines ? { card: cardView(job.card, job.cardLines, ctx.name) } : {}),
    jury: {
      ...(job.jury.plan ? { plan: verdictView(job.jury.plan) } : {}),
      work: job.jury.work.map(verdictView),
      fees: job.fees.map((f) => ({
        kind: f.kind,
        paid: amountView(f.asset, f.amount),
        ...(f.txId ? { txId: f.txId } : {}),
        ...(f.link ? { link: f.link } : {}),
        ...(f.error ? { error: f.error } : {}),
      })),
    },
    ...(job.signing
      ? {
          signing: {
            owner: job.signing.owner,
            message: job.signing.message,
            expiresAt: job.signing.expiresAt,
            ...(job.signing.signedAt ? { signedAt: job.signing.signedAt, by: job.signing.by } : {}),
          },
        }
      : {}),
    ...(run
      ? {
          run: {
            startedAt: run.startedAt,
            ...(run.finishedAt ? { finishedAt: run.finishedAt } : {}),
            steps: run.steps,
            ...(run.arrived === undefined ? {} : { arrived: run.arrived }),
            ...(run.result === undefined ? {} : { result: jsonSafe(run.result) }),
            ...(run.error ? { error: run.error } : {}),
            logs: run.logs,
            trades,
            purchases: purchases.map((p) => ({ ...p, answer: jsonSafe(p.answer) })),
            ...(run.benchmark ? { benchmark: run.benchmark } : {}),
          },
        }
      : {}),
    ...(ctx.settlement ? { settlement: settlementView(ctx.settlement, ctx.network) } : {}),
    audit: job.audit,
    ...(job.error ? { error: job.error } : {}),
  };
}

/** bigint inside plan results and answers becomes a string. */
export function jsonSafe(x: unknown): unknown {
  return JSON.parse(JSON.stringify(x ?? null, (_k, v) => (typeof v === "bigint" ? v.toString() : v)));
}

export function sellerViews(directory: SellerDirectory, track?: TrackRecord): SellerView[] {
  return directory.list().map((e) => {
    const m = e.manifest;
    const view: SellerView = { name: e.name, url: e.url, service: m?.service ?? "", status: e.online ? "online" : "offline" };
    if (e.ens) view.ens = { verified: e.online, records: e.ens.records, ...(e.error ? { error: e.error } : {}) };
    if (m) {
      view.price = { ...amountView(m.price.asset, BigInt(m.price.amount)), payTo: m.price.payTo };
      view.measurable = m.measurable;
      if (m.measurable && track) {
        const t = track.summary(e.name);
        view.track = { answers: t.answers, scored: t.scored, score: t.score };
      }
    }
    return view;
  });
}
