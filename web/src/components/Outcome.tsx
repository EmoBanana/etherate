import type { AuditView, BenchmarkView, FeeView, PurchaseView, SettlementView, VerdictView } from "../api/types";
import { ago, clock, cx, displays, fullStamp, shortClock, stamp } from "../lib/format";
import { useNow } from "../lib/useNow";
import { ChevronIcon } from "./Icons";
import { HashScan, Section, Tag } from "./ui";

/** The headline number for the DeFi demo: the agent's timing against plain DCA. */
export function Benchmark({ b }: { b: BenchmarkView }) {
  const bps = `${b.edgeBps > 0 ? "+" : ""}${b.edgeBps} bps`;
  const tone = b.edgeBps > 0 ? "text-seal" : b.edgeBps < 0 ? "text-stop" : "text-ink";
  return (
    <Section title="Against plain DCA">
      <div className="flex flex-wrap items-end gap-x-6 gap-y-2">
        <p className={cx("text-figure font-bold tracking-tight", tone)}>{bps}</p>
        <p className="max-w-prose pb-1 text-line">
          Sold at ${b.agentPrice.toFixed(4)} on average; plain DCA over the same window: ${b.dcaPrice.toFixed(4)} ({bps})
        </p>
      </div>
      <p className="mt-2 text-small text-ink-2">
        {b.trades} {b.trades === 1 ? "trade" : "trades"} on {b.pair}: {b.sold} for {b.bought}, from {clock(b.from)} to {clock(b.to)}.
      </p>
    </Section>
  );
}

/** Seller fees in escrow, then paid by quality in one transfer. */
export function Settlement({ s }: { s: SettlementView }) {
  const now = useNow(15_000);
  return (
    <Section
      title="Sellers paid by quality"
      aside={
        s.status === "settled" ? <Tag tone="seal">settled</Tag> : s.status === "failed" ? <Tag tone="stop">settlement failed</Tag> : <Tag>waiting</Tag>
      }
    >
      {s.status === "waiting" ? (
        <>
          <p className="max-w-prose">
            Seller fees are held in escrow until{" "}
            <time dateTime={s.settleAfter} title={fullStamp(s.settleAfter)} className="font-bold">
              {shortClock(s.settleAfter)}
            </time>{" "}
            ({ago(s.settleAfter, now)}), when every answer can be judged.
          </p>
          <ul className="mt-3 divide-y divide-rule border-y border-rule">
            {s.deposits.map((d, i) => (
              <li key={`${d.seller}-${i}`} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 py-2">
                <span className="break-all font-bold">{d.seller}</span>
                <span className="flex flex-wrap items-center gap-3">
                  {d.measurable ? <Tag tone="seal">scored against the market</Tag> : null}
                  <span className="font-bold">{d.paid.display}</span>
                  {d.link ? <HashScan href={d.link}>Deposit</HashScan> : null}
                </span>
              </li>
            ))}
          </ul>
        </>
      ) : null}

      {s.status === "settled" ? (
        <>
          <ul className="divide-y divide-rule border-y border-rule">
            {s.payouts.map((p, i) => (
              <li key={`${p.seller}-${i}`} className="grid gap-x-4 gap-y-1 py-2.5 sm:grid-cols-[1fr_9rem_7rem] sm:items-center">
                <div className="min-w-0">
                  <p className="break-all font-bold">{p.seller}</p>
                  <p className="text-small text-ink-2">{p.why}</p>
                </div>
                <div className="flex items-center gap-2" title={`Quality ${p.quality}`}>
                  <div className="bar flex-1" role="img" aria-label={`Quality ${Math.round(p.quality * 100)} percent`}>
                    <span style={{ width: `${Math.max(0, Math.min(1, p.quality)) * 100}%` }} />
                  </div>
                  <span className="w-10 text-right text-small">{Math.round(p.quality * 100)}%</span>
                </div>
                <p className="font-bold sm:text-right">{p.paid.display}</p>
              </li>
            ))}
          </ul>
          <dl className="mt-3 grid max-w-md grid-cols-[auto_1fr] gap-x-6 gap-y-1">
            <dt className="text-ink-2">Etherate's fee</dt>
            <dd className="font-bold">{displays(s.fee, "none")}</dd>
            <dt className="text-ink-2">Refunded to the agent</dt>
            <dd className="font-bold">{displays(s.refund, "none")}</dd>
          </dl>
          {s.link ? (
            <p className="mt-3">
              <HashScan href={s.link}>View the settlement on HashScan</HashScan>
              <span className="text-small text-ink-2">. Every seller was paid in that one transfer{s.settledAt ? `, ${stamp(s.settledAt)}` : ""}.</span>
            </p>
          ) : null}
        </>
      ) : null}

      {s.status === "failed" ? <p className="text-stop">{s.error ?? "The settlement did not go through."}</p> : null}
    </Section>
  );
}

const KIND = { plan: "Plan check", work: "Work check" } as const;

export function JuryFees({ fees }: { fees: FeeView[] }) {
  return (
    <div>
      <h2 className="mb-2 text-line font-bold">Jury fees paid</h2>
      <ul className="divide-y divide-rule border-y border-rule">
        {fees.map((f, i) => (
          <li key={i} className="py-2.5">
            <p className="flex flex-wrap items-baseline justify-between gap-x-3">
              <span>{KIND[f.kind]}</span>
              <span className="font-bold">{f.paid.display}</span>
            </p>
            {f.link ? <HashScan href={f.link} /> : null}
            {f.error ? <p className="text-small text-stop">{f.error}</p> : null}
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * One row per seller the jury judged. Work checks run, in order, on the
 * answers that cannot be scored against the market; when the counts agree,
 * each verdict is labelled with its seller.
 */
export function WorkChecks({ verdicts, purchases }: { verdicts: VerdictView[]; purchases: PurchaseView[] }) {
  const judged = purchases.filter((p) => !p.measurable);
  const named = judged.length === verdicts.length;
  const tone = { pass: "text-seal", split: "text-caution", fail: "text-stop", insufficient: "text-mute" } as const;
  return (
    <Section title="Work checks">
      <ul className="divide-y divide-rule border-y border-rule">
        {verdicts.map((v, i) => (
          <li key={`${v.subject}-${i}`} className="py-2.5">
            <p className="font-bold">{named ? judged[i]!.seller : `Answer ${i + 1}`}</p>
            <p className={cx("font-bold", tone[v.outcome])}>{v.summary}</p>
            {v.seats
              .filter((s) => s.status === "voted" && s.verdict !== "pass")
              .map((s) => (
                <p key={s.seat} className="text-small text-ink-2">
                  {s.model}: {s.reason}
                </p>
              ))}
          </li>
        ))}
      </ul>
    </Section>
  );
}

/** The job's audit trail: every message written for it, on Hedera when there is a topic. */
export function Receipts({ audit }: { audit: AuditView }) {
  const msgs = audit.messages;
  const shown = msgs.length > 10 ? msgs.slice(-6) : msgs;
  const hidden = msgs.length > 10 ? msgs.slice(0, -6) : [];
  const row = (m: AuditView["messages"][number], i: number) => (
    <li key={`${m.seq ?? "x"}-${m.type}-${i}`} className="grid grid-cols-[3rem_1fr_auto] items-baseline gap-x-3 py-1.5">
      <span className="text-micro text-ink-2">{m.seq !== undefined ? `#${m.seq}` : ""}</span>
      <span className="min-w-0">
        <code className="text-small">{m.type}</code>
        {m.error ? <span className="block text-small text-stop">{m.error}</span> : null}
      </span>
      <span className="flex items-baseline gap-3">
        <time dateTime={m.at} className="text-micro text-ink-2">
          {clock(m.at)}
        </time>
        {m.link ? <HashScan href={m.link}>View</HashScan> : null}
      </span>
    </li>
  );
  return (
    <Section
      title="Receipts"
      aside={audit.link ? <HashScan href={audit.link}>Open the audit topic on HashScan</HashScan> : <span className="text-small text-ink-2">Not on Hedera: the server has no audit topic.</span>}
    >
      {msgs.length ? (
        <>
          {hidden.length ? (
            <details className="disclosure mb-1 text-small">
              <summary className="text-ink-2">
                <ChevronIcon size={14} className="chev" />
                {hidden.length} earlier {hidden.length === 1 ? "message" : "messages"}
              </summary>
              <ol className="divide-y divide-rule/70">{hidden.map(row)}</ol>
            </details>
          ) : null}
          <ol className="divide-y divide-rule/70 border-y border-rule">{shown.map((m, i) => row(m, i + hidden.length))}</ol>
        </>
      ) : (
        <p className="text-ink-2">Nothing written yet.</p>
      )}
    </Section>
  );
}
