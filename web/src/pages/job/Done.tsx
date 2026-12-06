import { Link } from "react-router";
import type { JobView } from "../../api/types";
import { Purchases, Trades } from "../../components/Activity";
import { ChevronIcon, CrossIcon, MinusIcon, TickIcon } from "../../components/Icons";
import { Benchmark, JuryFees, Receipts, Settlement, WorkChecks } from "../../components/Outcome";
import { Timeline } from "../../components/Timeline";
import { Problem, Section } from "../../components/ui";
import { clock, cx, span } from "../../lib/format";
import { Drafts, SignedCard, usePlanAgain } from "./parts";

/** Status completed, failed or cancelled: what happened, what arrived, who got paid, and the receipts. */
export function Done({ job }: { job: JobView }) {
  const run = job.run;
  const again = usePlanAgain(job);
  const ranFor = run?.finishedAt ? span(Date.parse(run.finishedAt) - Date.parse(run.startedAt)) : undefined;

  const outcome =
    job.status === "completed"
      ? {
          title: "Completed",
          tone: "text-seal",
          Icon: TickIcon,
          line: run?.finishedAt ? `Finished at ${clock(run.finishedAt)}${ranFor ? `, ${ranFor} after it started` : ""}.` : "",
        }
      : job.status === "failed"
        ? { title: "Failed", tone: "text-stop", Icon: CrossIcon, line: job.error ?? run?.error ?? "The job failed." }
        : {
            title: "Cancelled",
            tone: "text-mute",
            Icon: MinusIcon,
            line: run ? "The program stopped before its next step. A transaction already sent still settles." : "Cancelled before it ran.",
          };

  const hasAside = Boolean(job.card || job.jury.fees.length || run);

  return (
    <div className="space-y-10">
      <div className="max-w-3xl">
        <h1 className={cx("flex items-center gap-2.5 text-h1", outcome.tone)}>
          <outcome.Icon size={30} />
          {outcome.title}
        </h1>
        {outcome.line ? (
          <p className={cx("mt-2 max-w-[70ch] break-words text-line", job.status === "failed" ? "text-stop" : "text-ink-2")}>{outcome.line}</p>
        ) : null}

        {run && run.arrived !== undefined ? (
          <p className={cx("mt-4 flex items-center gap-2 text-line font-bold", run.arrived ? "text-seal" : "text-stop")}>
            {run.arrived ? <TickIcon size={20} /> : <CrossIcon size={20} />}
            {run.arrived ? "The signed minimum arrived" : "The signed minimum did not arrive"}
          </p>
        ) : null}

        <div className="mt-5 flex flex-wrap items-center gap-3">
          <Link to="/" className="btn btn-quiet text-small">
            Start a new job
          </Link>
          {job.status !== "completed" ? (
            <button type="button" className="btn btn-quiet text-small" onClick={() => void again.planAgain()} disabled={again.busy}>
              {again.busy ? "Planning…" : "Plan this goal again"}
            </button>
          ) : null}
        </div>
        {again.error ? (
          <div className="mt-3">
            <Problem>{again.error}</Problem>
          </div>
        ) : null}
      </div>

      <div className={cx("grid gap-x-10 gap-y-10", hasAside && "lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]")}>
        <div className="min-w-0 space-y-10">
          {run?.benchmark ? <Benchmark b={run.benchmark} /> : null}
          {job.settlement ? <Settlement s={job.settlement} /> : null}
          {job.jury.work.length ? <WorkChecks verdicts={job.jury.work} purchases={run?.purchases ?? []} /> : null}
          {run ? (
            <Section title="What the program did">
              <Timeline steps={run.steps} />
              {run.logs.length ? (
                <details className="disclosure mt-4 text-small">
                  <summary className="text-ink-2">
                    <ChevronIcon size={14} className="chev" />
                    Program log ({run.logs.length} {run.logs.length === 1 ? "line" : "lines"})
                  </summary>
                  <pre className="code mt-2 max-h-64 text-[0.75rem]" tabIndex={0} aria-label="Program log">
                    <code>{run.logs.join("\n")}</code>
                  </pre>
                </details>
              ) : null}
            </Section>
          ) : job.attempts.length ? (
            <Section title="Drafts">
              <Drafts attempts={job.attempts} />
            </Section>
          ) : null}
        </div>

        {hasAside ? (
          <aside className="min-w-0 space-y-8">
            <SignedCard job={job} />
            {job.jury.fees.length ? <JuryFees fees={job.jury.fees} /> : null}
            {run ? <Trades trades={run.trades} /> : null}
            {run ? <Purchases purchases={run.purchases} /> : null}
          </aside>
        ) : null}
      </div>

      <Receipts audit={job.audit} />
    </div>
  );
}
