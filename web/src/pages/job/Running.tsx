import type { JobView } from "../../api/types";
import { Purchases, Trades } from "../../components/Activity";
import { Timeline } from "../../components/Timeline";
import { Problem } from "../../components/ui";
import { span } from "../../lib/format";
import { useNow } from "../../lib/useNow";
import { SignedCard, useCancel } from "./parts";

/** Status running: the timeline fills as the signed program writes. */
export function Running({ job, onJob }: { job: JobView; onJob: (j: JobView) => void }) {
  const run = job.run;
  const now = useNow(1000);
  const { cancel, busy, error } = useCancel(job, onJob);
  const steps = run?.steps ?? [];
  const started = run ? Date.parse(run.startedAt) : now;

  return (
    <div className="grid gap-x-10 gap-y-8 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
      <div className="min-w-0">
        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0 flex-1">
            <h1 className="flex items-center gap-2.5 text-h2">
              <span className="pulse inline-block size-2.5 rounded-full bg-seal" aria-hidden />
              Running
            </h1>
            <p className="mt-1 text-ink-2">
              Started {span(now - started)} ago.
              {job.card?.maxDuration ? ` Runs for at most ${job.card.maxDuration}.` : ""} The guard holds every write to the card you signed.
            </p>
          </div>
          <button type="button" className="btn btn-quiet shrink-0" onClick={() => void cancel()} disabled={busy}>
            {busy ? "Stopping…" : "Stop"}
          </button>
        </div>
        {busy && !error ? (
          <p className="mt-3 font-bold" role="status">
            Stopping before the next step. A transaction already sent still settles.
          </p>
        ) : null}
        {error ? (
          <div className="mt-3">
            <Problem>{error}</Problem>
          </div>
        ) : null}
        <div className="mt-6">
          <Timeline steps={steps} pending={steps.length ? "Waiting for the next step" : "Starting the signed program"} />
        </div>
      </div>

      <aside className="min-w-0 space-y-8">
        <SignedCard job={job} />
        <Trades trades={run?.trades ?? []} live />
        <Purchases purchases={run?.purchases ?? []} live />
      </aside>
    </div>
  );
}
