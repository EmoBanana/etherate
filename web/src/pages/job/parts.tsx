import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useNavigate } from "react-router";
import { api, errorText } from "../../api/client";
import type { JobView } from "../../api/types";
import { TickIcon } from "../../components/Icons";
import { CardLines, Mandate, PlanSeal } from "../../components/Mandate";
import { clock, cx, shortAddr } from "../../lib/format";

/** The drafts the agent wrote: the "iterate" in the tagline. Rejected ones get the red pen. */
export function Drafts({ attempts, working }: { attempts: JobView["attempts"]; working?: boolean }) {
  if (!attempts.length && !working) return null;
  return (
    <ol className="space-y-2.5" aria-live="polite">
      {attempts.map((a) => (
        <li key={a.n} className="grid grid-cols-[1.75rem_1fr] gap-x-2">
          <span
            className={cx(
              "mt-0.5 grid size-6 place-items-center rounded-full border text-micro font-bold",
              a.accepted ? "border-seal bg-seal text-paper" : "border-stop/60 text-stop",
            )}
            aria-hidden
          >
            {a.accepted ? <TickIcon size={13} /> : a.n}
          </span>
          <p className="min-w-0 break-words">
            {a.accepted ? (
              <span className="font-bold text-seal">Draft {a.n} accepted</span>
            ) : (
              <>
                <span className="struck font-bold text-stop">Draft {a.n}</span> <span className="font-bold">rejected:</span>{" "}
                <span className="text-ink-2">{a.reason ?? "no reason given"}</span>
              </>
            )}
          </p>
        </li>
      ))}
      {working ? (
        <li className="grid grid-cols-[1.75rem_1fr] gap-x-2">
          <span className="mt-0.5 grid size-6 place-items-center rounded-full border border-ink-2/50 text-micro font-bold text-ink-2" aria-hidden>
            {attempts.length + 1}
          </span>
          <p className="flex items-center gap-2 text-ink-2">
            <span className="pulse inline-block size-2 rounded-full bg-ink-2" aria-hidden />
            Draft {attempts.length + 1}: writing the program and dry-running it in simulated markets
          </p>
        </li>
      ) : null}
    </ol>
  );
}

/** "Your agent wrote 3 drafts: 2 were rejected in dry runs." */
export function draftsSummary(attempts: JobView["attempts"]): string {
  const rejected = attempts.filter((a) => !a.accepted).length;
  const n = attempts.length;
  if (n <= 1) return "Your agent's first draft passed every dry run.";
  return `Your agent wrote ${n} drafts: ${rejected} ${rejected === 1 ? "was" : "were"} rejected in dry runs.`;
}

/** Who signed, and when: the endorsement on a signed card. */
export function Endorsement({ signing }: { signing: NonNullable<JobView["signing"]> }) {
  if (!signing.signedAt) return null;
  return (
    <p className="flex flex-wrap items-center gap-x-2 text-small">
      <TickIcon size={15} className="text-seal" />
      {signing.by === "local" ? (
        <span>Approved in the terminal</span>
      ) : (
        <span>
          Signed once by{" "}
          <code className="font-bold" title={signing.owner}>
            {shortAddr(signing.owner)}
          </code>
        </span>
      )}
      <time dateTime={signing.signedAt} className="text-ink-2">
        at {clock(signing.signedAt)}
      </time>
    </p>
  );
}

/** The card the owner signed, small, beside the run. */
export function SignedCard({ job }: { job: JobView }) {
  if (!job.card || !job.plan) return null;
  return (
    <Mandate compact seal={<PlanSeal hash={job.plan.hash} size={60} />} footer={job.signing ? <Endorsement signing={job.signing} /> : undefined}>
      <h2 className="mb-1 text-line font-bold">{job.signing?.signedAt ? "The signed card" : "The card, unsigned"}</h2>
      <CardLines lines={job.card.lines} compact />
      {job.jury.plan ? <p className="mt-2 text-small text-ink-2">{job.jury.plan.summary}</p> : null}
    </Mandate>
  );
}

/** Start the same goal again with the same checks, for fresh quotes. */
export function usePlanAgain(job: JobView) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  async function planAgain() {
    setBusy(true);
    setError(undefined);
    try {
      const next = await api.createJob({ goal: job.goal, planCheck: job.options.planCheck, workCheck: job.options.workCheck });
      void queryClient.invalidateQueries({ queryKey: ["jobs"] });
      navigate(`/jobs/${next.id}`, { state: { job: next } });
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }
  return { planAgain, busy, error };
}

/** POST /jobs/:id/cancel, for Cancel (before the run) and Stop (during it). */
export function useCancel(job: JobView, onJob: (j: JobView) => void) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  async function cancel() {
    setBusy(true);
    setError(undefined);
    try {
      onJob(await api.cancel(job.id));
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  }
  return { cancel, busy, error };
}
