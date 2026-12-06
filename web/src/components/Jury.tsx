import type { ConfigView, SeatView, VerdictView } from "../api/types";
import { cx, shortHash } from "../lib/format";
import { AlertIcon, ChevronIcon, CrossIcon, MinusIcon, TickIcon } from "./Icons";

const TONE = {
  pass: { text: "text-seal", border: "border-seal", Icon: TickIcon },
  split: { text: "text-caution", border: "border-caution", Icon: AlertIcon },
  fail: { text: "text-stop", border: "border-stop", Icon: CrossIcon },
  insufficient: { text: "text-mute", border: "border-mute", Icon: MinusIcon },
} as const;

const BALLOT: Record<NonNullable<SeatView["verdict"]>, string> = { pass: "Pass", fail: "Fail", unsure: "Unsure" };

/** Seats that did not say pass. */
export const dissent = (v: VerdictView) => v.seats.filter((s) => s.status === "voted" && s.verdict !== "pass");

/** "Jury: 3 of 3 say this matches your goal", coloured by outcome, with dissent spelled out. */
export function JuryLine({ verdict }: { verdict: VerdictView }) {
  const tone = TONE[verdict.outcome];
  const against = dissent(verdict);
  const showDissent = (verdict.outcome === "split" || verdict.outcome === "fail") && against.length > 0;
  return (
    <div className={cx("mt-4", verdict.outcome === "fail" && "rounded-md border border-stop/40 bg-stop/5 p-3")}>
      <p className={cx("flex items-start gap-2 text-line font-bold", tone.text)}>
        <tone.Icon size={20} className="mt-0.5 shrink-0" />
        <span>{verdict.summary}</span>
      </p>
      {showDissent ? (
        <ul className={cx("mt-2 ml-2.5 space-y-1.5 border-l-2 pl-4", tone.border)}>
          {against.map((s) => (
            <li key={s.seat} className="text-small">
              <span className={cx("font-bold", tone.text)}>{s.model}</span>{" "}
              <span className="text-ink-2">({BALLOT[s.verdict ?? "unsure"].toLowerCase()})</span> {s.reason}
            </li>
          ))}
        </ul>
      ) : null}
      {verdict.outcome === "fail" ? (
        <p className="mt-2 text-small font-bold text-stop">The jury found this plan does not match your goal. You can still sign once, but read their reasons first.</p>
      ) : null}
      <Votes seats={verdict.seats} />
    </div>
  );
}

function Votes({ seats }: { seats: SeatView[] }) {
  if (!seats.length) return null;
  return (
    <details className="disclosure mt-2 text-small">
      <summary className="text-ink-2">
        <ChevronIcon size={14} className="chev" />
        How each juror voted
      </summary>
      <ul className="mt-2 space-y-2">
        {seats.map((s) => (
          <li key={s.seat} className="grid gap-x-3 sm:grid-cols-[10rem_1fr]">
            <div>
              <span className="font-bold">{s.model}</span>
              <span className="block text-micro text-ink-2">
                {s.seat}, {s.family}
              </span>
            </div>
            <div>
              {s.status === "voted" ? (
                <p>
                  <span className={cx("font-bold", s.verdict === "pass" ? "text-seal" : s.verdict === "fail" ? "text-stop" : "text-caution")}>
                    {BALLOT[s.verdict ?? "unsure"]}
                  </span>
                  {typeof s.confidence === "number" ? <span className="text-ink-2">, {Math.round(s.confidence * 100)}% sure</span> : null}. {s.reason}
                </p>
              ) : (
                <p className="text-mute">Did not answer{s.error ? `: ${s.error}` : "."}</p>
              )}
              {s.commit ? (
                <p className="text-micro text-ink-2">
                  Sealed vote <code title={s.commit}>{shortHash(s.commit)}</code>, published before any vote was revealed
                </p>
              ) : null}
            </div>
          </li>
        ))}
      </ul>
    </details>
  );
}

/** The three seats while the jury reviews: waiting, then each vote once revealed. */
export function JuryBench({ config, verdict, sealed }: { config?: ConfigView; verdict?: VerdictView; sealed: number }) {
  const seats: { seat: string; family: string; model: string; vote?: SeatView }[] = verdict
    ? verdict.seats.map((s) => ({ seat: s.seat, family: s.family, model: s.model, vote: s }))
    : (config?.jury.seats ?? []);
  const total = seats.length || 3;
  return (
    <div>
      <ul className="grid gap-2 sm:grid-cols-3">
        {seats.map((s) => {
          const v = s.vote;
          return (
            <li key={s.seat} className="rounded-md border border-rule px-3 py-2.5">
              <p className="font-bold leading-tight">{s.model}</p>
              <p className="text-micro text-ink-2">
                {s.seat}, {s.family}
              </p>
              <p className="mt-2 flex items-center gap-1.5 text-small">
                {!v ? (
                  <>
                    <span className="pulse inline-block size-2 rounded-full bg-ink-2" aria-hidden />
                    <span className="text-ink-2">Reviewing</span>
                  </>
                ) : v.status === "voted" ? (
                  <span className={cx("font-bold", v.verdict === "pass" ? "text-seal" : v.verdict === "fail" ? "text-stop" : "text-caution")}>
                    Voted {BALLOT[v.verdict ?? "unsure"].toLowerCase()}
                  </span>
                ) : (
                  <span className="text-mute">Did not answer</span>
                )}
              </p>
            </li>
          );
        })}
      </ul>
      {!verdict ? (
        <p className="mt-2 flex items-center gap-2 text-small text-ink-2" aria-live="polite">
          <span className="flex gap-1" aria-hidden>
            {Array.from({ length: total }, (_, i) => (
              <span key={i} className={cx("inline-block size-2.5 rounded-full border border-seal", i < sealed && "bg-seal")} />
            ))}
          </span>
          {sealed} of {total} sealed votes in. Votes are revealed together.
        </p>
      ) : null}
    </div>
  );
}
