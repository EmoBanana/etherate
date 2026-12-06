import type { ConfigView, JobView } from "../../api/types";
import { JuryBench } from "../../components/Jury";
import { BlankSeal, CardLines, Mandate, PendingLines } from "../../components/Mandate";
import { Problem } from "../../components/ui";
import { span } from "../../lib/format";
import { useNow } from "../../lib/useNow";
import { Drafts, useCancel } from "./parts";

/** Status planning, then checking: drafts as they come back, then the jury at work. */
export function Planning({ job, config, onJob }: { job: JobView; config?: ConfigView; onJob: (j: JobView) => void }) {
  const checking = job.status === "checking";
  const accepted = job.attempts.some((a) => a.accepted);
  const sealed = job.audit.messages.filter((m) => m.type === "jury.commit").length;
  const { cancel, busy, error } = useCancel(job, onJob);
  // A local model can take minutes over a draft: show that it is still at work.
  const now = useNow(1000);
  const elapsed = span(Math.max(0, now - Date.parse(job.createdAt)));

  return (
    <div className="mx-auto max-w-3xl">
      <h1 className="text-h2">{checking ? "The jury is reviewing the plan" : "Your agent is planning"}</h1>
      <p className="mt-2 max-w-[62ch] text-ink-2">
        {checking
          ? "Three jurors from different model families read the program and vote in secret. Each vote is sealed before any is revealed."
          : "Each draft runs in simulated markets first. A draft that overspends, throws or runs too long goes back with the reason."}
      </p>

      <Mandate seal={<BlankSeal />} className="mt-6">
        <CardLines lines={[`Goal: ${job.goal}`]} />
        <PendingLines note={checking ? "after the jury" : "after dry runs"} />

        <div className="clear-both pt-6">
          <h2 className="mb-3 text-line font-bold">Drafts</h2>
          <Drafts attempts={job.attempts} working={job.status === "planning" && !accepted} />
        </div>

        {checking ? (
          <div className="pt-6">
            <h2 className="mb-3 text-line font-bold">Jury reviewing the plan</h2>
            <JuryBench config={config} verdict={job.jury.plan} sealed={sealed} />
          </div>
        ) : null}
      </Mandate>

      <div className="mt-4 flex flex-wrap items-center gap-3">
        <p className="text-small text-ink-2" title="Since you started the job">
          Working for {elapsed}
        </p>
        <button type="button" className="btn btn-quiet ml-auto text-small" onClick={() => void cancel()} disabled={busy}>
          {busy ? "Cancelling…" : "Cancel"}
        </button>
        {error ? <Problem>{error}</Problem> : null}
      </div>
    </div>
  );
}
