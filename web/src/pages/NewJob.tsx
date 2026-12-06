import { useQueryClient } from "@tanstack/react-query";
import { type FormEvent, type KeyboardEvent, useRef, useState } from "react";
import { Link, useNavigate } from "react-router";
import { ApiError, api, errorText } from "../api/client";
import { useConfig } from "../api/hooks";
import type { AmountView } from "../api/types";
import { BlankSeal, Mandate, PendingLines } from "../components/Mandate";
import { Orbit } from "../components/Orbit";
import { Problem } from "../components/ui";
import { useTitle } from "../lib/useTitle";

const PLACEHOLDER = "Move up to 100 HBAR into USDC this week, buying only when the forecast is down.";
const MAX = 500;

/** Goals the planner handles well, to start from in a demo instead of typing. */
const EXAMPLES = [
  { label: "20 HBAR over ten minutes", goal: "Move 20 HBAR into USDC over ten minutes. Consult the sellers first." },
  { label: "10 HBAR right now", goal: "Swap 10 HBAR into USDC now." },
  { label: "Up to 100 HBAR, only when the forecast is down", goal: PLACEHOLDER },
];

export function NewJob() {
  useTitle("New job");
  const { data: config } = useConfig();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [goal, setGoal] = useState("");
  const [planCheck, setPlanCheck] = useState(true);
  const [workCheck, setWorkCheck] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  // Through a shared link, starting a job needs the server's token; watching doesn't.
  const [watchOnly, setWatchOnly] = useState(false);
  const box = useRef<HTMLTextAreaElement>(null);

  const ready = goal.trim().length > 0 && !busy;

  async function submit(e?: FormEvent) {
    e?.preventDefault();
    if (!ready) return;
    setBusy(true);
    setError(undefined);
    try {
      const job = await api.createJob({ goal: goal.trim(), planCheck, workCheck });
      void queryClient.invalidateQueries({ queryKey: ["jobs"] });
      navigate(`/jobs/${job.id}`, { state: { job } });
    } catch (err) {
      setError(errorText(err));
      setWatchOnly(err instanceof ApiError && err.status === 401);
      setBusy(false);
    }
  }

  // Ctrl+Enter or Cmd+Enter sends from the goal box.
  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) void submit();
  };

  return (
    <div className="mx-auto max-w-3xl">
      <div className="flex items-center justify-between gap-8">
        <div>
          <h1 id="goal-label" className="text-h1 sm:text-[3rem] sm:leading-[1.04]">
            What should your agent do?
          </h1>
          <p className="mt-4 max-w-[52ch] text-line text-ink-2">
            It writes the whole job as one program and tests it in simulated markets. You read the worst case on one card, and sign once.
          </p>
        </div>
        <Orbit size={168} className="hidden shrink-0 md:block" />
      </div>

      <form onSubmit={submit} className="mt-10">
        <Mandate seal={<BlankSeal />} label="New job">
          <p className="text-line font-bold">Goal</p>
          <p id="goal-hint" className="mt-1 max-w-[44ch] text-small text-ink-2">
            Say how much, which assets, and any condition or deadline. Your agent works out the steps.
          </p>
          <textarea
            ref={box}
            id="goal"
            aria-labelledby="goal-label"
            aria-describedby="goal-hint"
            value={goal}
            onChange={(e) => setGoal(e.target.value)}
            onKeyDown={onKeyDown}
            placeholder={PLACEHOLDER}
            maxLength={MAX}
            rows={4}
            autoFocus
            className="clear-both mt-4 block w-full resize-y rounded-md border border-rule bg-white/70 px-3.5 py-3 text-[1.25rem] leading-snug font-bold text-ink placeholder:font-normal placeholder:italic placeholder:text-ink-2 focus:border-ink focus:outline-none"
          />
          <div className="mt-2 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
            <p className="flex flex-wrap items-baseline gap-x-3 gap-y-1 text-small">
              <span className="text-ink-2">Or start from</span>
              {EXAMPLES.map((ex) => (
                <button
                  key={ex.label}
                  type="button"
                  className="link text-ink"
                  onClick={() => {
                    setGoal(ex.goal);
                    box.current?.focus();
                  }}
                >
                  {ex.label}
                </button>
              ))}
            </p>
            <p className="text-micro text-ink-2" aria-live="polite">
              {goal.length > MAX - 100 ? `${goal.length} of ${MAX} characters` : ""}
            </p>
          </div>
          <PendingLines />
          <p className="mt-2 text-micro text-ink-2">Your agent fills these in from its worst case across every simulated market.</p>

          <fieldset className="clear-both mt-7 space-y-4">
            <legend className="sr-only">Checks</legend>
            <Check
              checked={planCheck}
              onChange={setPlanCheck}
              label="Plan check"
              price={config?.jury.planCheckPrice}
              hint="Three independent AI jurors confirm the program matches your goal."
            />
            <Check
              checked={workCheck}
              onChange={setWorkCheck}
              label="Work check"
              price={config?.jury.workCheckPrice}
              hint="Jurors judge seller answers that can't be measured."
            />
          </fieldset>

          <div className="mt-7 border-t border-ink/70 pt-5">
            <button type="submit" className="btn btn-primary min-w-40 text-line" disabled={!ready}>
              {busy ? "Sending…" : "Plan it"}
            </button>
            {error ? (
              <div className="mt-4">
                <Problem
                  action={
                    watchOnly ? (
                      <Link to="/jobs" className="link font-bold">
                        Watch the jobs on this server
                      </Link>
                    ) : undefined
                  }
                >
                  {error}
                </Problem>
              </div>
            ) : null}
          </div>
        </Mandate>
      </form>
    </div>
  );
}

function Check({
  checked,
  onChange,
  label,
  price,
  hint,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  label: string;
  price?: AmountView;
  hint: string;
}) {
  return (
    <label className="grid cursor-pointer grid-cols-[1.25rem_1fr] gap-x-3">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} className="mt-1 size-4.5" />
      <span>
        <span className="leader">
          <span className="font-bold">{label}</span>
          <span className="text-small font-bold">{price ? price.display : <span className="font-normal text-ink-2">no fee</span>}</span>
        </span>
        <span className="block text-small text-ink-2">{hint}</span>
      </span>
    </label>
  );
}
