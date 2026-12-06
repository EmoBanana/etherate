import type { PurchaseView, TradeView } from "../api/types";
import { clock, pretty } from "../lib/format";
import { ChevronIcon } from "./Icons";
import { HashScan, Tag } from "./ui";

export function Trades({ trades, live }: { trades: TradeView[]; live?: boolean }) {
  return (
    <div>
      <h2 className="mb-2 text-line font-bold">Trades</h2>
      {trades.length ? (
        <ul className="divide-y divide-rule border-y border-rule">
          {trades.map((t, i) => (
            <li key={`${t.txId}-${i}`} className="py-2.5">
              <p className="flex flex-wrap items-baseline justify-between gap-x-3">
                <span className="font-bold">
                  {t.sold.display} for {t.bought.display}
                </span>
                <time dateTime={t.at} className="text-micro text-ink-2">
                  {clock(t.at)}
                </time>
              </p>
              {t.link ? <HashScan href={t.link} /> : null}
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-small text-ink-2">{live ? "No trades yet." : "No trades."}</p>
      )}
    </div>
  );
}

export function Purchases({ purchases, live }: { purchases: PurchaseView[]; live?: boolean }) {
  return (
    <div>
      <h2 className="mb-2 text-line font-bold">Answers bought</h2>
      {purchases.length ? (
        <ul className="divide-y divide-rule border-y border-rule">
          {purchases.map((p, i) => (
            <li key={`${p.at}-${i}`} className="py-2.5">
              <p className="flex flex-wrap items-baseline justify-between gap-x-3">
                <span className="break-all font-bold">{p.seller}</span>
                <span className="font-bold">{p.paid.display}</span>
              </p>
              {p.question ? <p className="text-small text-ink-2">{p.question}</p> : null}
              <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1">
                {p.measurable ? <Tag tone="seal">measured later</Tag> : null}
                {p.link ? <HashScan href={p.link} /> : null}
              </div>
              <details className="disclosure mt-1.5 text-small">
                <summary className="text-ink-2">
                  <ChevronIcon size={14} className="chev" />
                  The answer
                </summary>
                <pre className="code mt-2 max-h-72 text-[0.75rem]" tabIndex={0} aria-label={`Answer from ${p.seller}`}>
                  <code>{pretty(p.answer)}</code>
                </pre>
              </details>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-small text-ink-2">{live ? "No answers bought yet." : "No answers bought."}</p>
      )}
    </div>
  );
}
