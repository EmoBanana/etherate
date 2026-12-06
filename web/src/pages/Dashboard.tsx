import type { ReactNode } from "react";
import { useStats } from "../api/hooks";
import type { AmountView } from "../api/types";
import { Loading, Problem } from "../components/ui";
import { displays } from "../lib/format";
import { useTitle } from "../lib/useTitle";

export function Dashboard() {
  useTitle("Dashboard");
  const { data: stats, error, isPending } = useStats();

  return (
    <div className="mx-auto max-w-5xl">
      <h1 className="text-h1">Dashboard</h1>
      <p className="mt-2 text-line text-ink-2">Every job on this server, and who earned what.</p>

      <div className="mt-8">
        {isPending ? (
          <Loading>Loading totals</Loading>
        ) : error ? (
          <Problem>{error.message}</Problem>
        ) : stats ? (
          <dl className="grid border-y border-rule sm:grid-cols-2 lg:grid-cols-4 lg:divide-x lg:divide-rule">
            <Figure label="Jobs run" value={String(stats.jobs)} />
            <Figure label="Completed" value={String(stats.completed)} />
            <Figure
              label="Sellers earned"
              value={displays(stats.sellers.paid, "0")}
              note={
                <>
                  Refunded to agents: {displays(stats.sellers.refunded, "none")}
                  <br />
                  {stats.sellers.settlements} {stats.sellers.settlements === 1 ? "settlement" : "settlements"} out of escrow
                </>
              }
            />
            <Figure label="Etherate earned" value={<Earned market={stats.revenue.marketFees} jury={stats.revenue.juryFees} />} />
          </dl>
        ) : null}
      </div>
    </div>
  );
}

/** Market fees and jury fees side by side, as the backend formatted them; the browser adds nothing up. */
function Earned({ market, jury }: { market: AmountView[]; jury: AmountView[] }) {
  if (!market.length && !jury.length) return <>0</>;
  return (
    <span className="block space-y-1">
      <span className="block text-h3">
        {displays(market, "0")} <span className="text-small font-normal text-ink-2">market fees</span>
      </span>
      <span className="block text-h3">
        {displays(jury, "0")} <span className="text-small font-normal text-ink-2">jury fees</span>
      </span>
    </span>
  );
}

function Figure({ label, value, note }: { label: string; value: ReactNode; note?: ReactNode }) {
  return (
    <div className="border-b border-rule px-1 py-5 last:border-b-0 sm:px-5 lg:border-b-0 lg:first:pl-1">
      <dt className="text-small text-ink-2">{label}</dt>
      <dd className="mt-1 text-h1 font-bold tracking-tight break-words">{value}</dd>
      {note ? <dd className="mt-2 text-micro text-ink-2">{note}</dd> : null}
    </div>
  );
}
