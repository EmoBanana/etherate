import type { StepView } from "../api/types";
import { clock, cx, refusalReason } from "../lib/format";
import { CrossIcon, ShieldIcon, TickIcon } from "./Icons";
import { HashScan } from "./ui";

/** Every write as it happened, newest at the bottom. Refusals are the guard at work, so they stand out. */
export function Timeline({ steps, pending }: { steps: StepView[]; pending?: string }) {
  if (!steps.length && !pending) return <p className="text-ink-2">The program made no writes.</p>;
  return (
    <ol className="timeline" aria-live="polite">
      {steps.map((s, i) => (
        <li key={`${s.at}-${i}`} className={cx(s.status === "refused" && "step-refused")}>
          <span className={cx("node", s.status === "done" && "text-seal", s.status === "failed" && "text-ink-2")}>
            {s.status === "done" ? <TickIcon size={15} /> : s.status === "refused" ? <ShieldIcon size={15} /> : <CrossIcon size={14} />}
          </span>
          <div className="min-w-0 pt-0.5">
            <p className="flex flex-wrap items-baseline justify-between gap-x-3">
              <span className={cx("break-words font-bold", s.status === "refused" && "text-stop", s.status === "failed" && "text-ink-2")}>
                {s.status === "refused" ? <span className="sr-only">Refused: </span> : s.status === "failed" ? <span className="sr-only">Failed: </span> : null}
                {s.label}
              </span>
              <time dateTime={s.at} className="text-micro text-ink-2">
                {clock(s.at)}
              </time>
            </p>
            {s.status === "refused" ? (
              <p className="mt-0.5 font-bold text-stop">Blocked: {refusalReason(s) || "outside the signed card"}</p>
            ) : s.detail ? (
              <p className={cx("mt-0.5 break-words text-small", s.status === "failed" ? "text-ink" : "text-ink-2")}>{s.detail}</p>
            ) : null}
            {s.link ? (
              <p className="mt-0.5">
                <HashScan href={s.link} />
              </p>
            ) : null}
          </div>
        </li>
      ))}
      {pending ? (
        <li>
          <span className="node">
            <span className="pulse inline-block size-2 rounded-full bg-ink-2" aria-hidden />
          </span>
          <p className="pt-0.5 text-ink-2">{pending}</p>
        </li>
      ) : null}
    </ol>
  );
}
