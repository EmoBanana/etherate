import { useQueryClient } from "@tanstack/react-query";
import { type FormEvent, type KeyboardEvent, useRef, useState } from "react";
import { Link, useNavigate } from "react-router";
import { ApiError, api, errorText } from "../api/client";
import { useConfig } from "../api/hooks";
import type { AmountView } from "../api/types";
import { Mandate } from "../components/Mandate";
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
    <div className="mx-auto max-w-[44rem] pt-4 sm:pt-12">
      <h1 id="goal-label" className="text-center text-h1 sm:text-[3.5rem] sm:leading-[1.02]">
        What should your agent do?
      </h1>
      <p className="mx-auto mt-4 max-w-[62ch] text-center text-line text-balance text-ink-2">
        One program, tested in six simulated markets. You sign the worst case once.
      </p>

      <form onSubmit={submit} className="mt-10">
        <Mandate label="New job" className="composer p-2!">
          <textarea
            ref={box}
            id="goal"
            aria-labelledby="goal-label"
            value={goal}
            onChange={(e) => setGoal(e.target.value)}
            onKeyDown={onKeyDown}
            placeholder={PLACEHOLDER}
            maxLength={MAX}
            rows={3}
            autoFocus
            className="block w-full resize-none bg-transparent px-4 pt-3.5 pb-2 text-[1.1875rem] leading-snug text-ink placeholder:text-mute focus:outline-none"
          />
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-rule px-3 pt-3 pb-1">
            <fieldset className="flex flex-wrap items-center gap-x-5 gap-y-2">
              <legend className="sr-only">Checks</legend>
              <Check
                checked={planCheck}
                onChange={setPlanCheck}
                label="Plan check"
                price={config?.jury.planCheckPrice}
                known={!!config}
                hint="Three AI jurors confirm the program matches your goal."
              />
              <Check
                checked={workCheck}
                onChange={setWorkCheck}
                label="Work check"
                price={config?.jury.workCheckPrice}
                known={!!config}
                hint="Jurors judge seller answers the market can't score."
              />
            </fieldset>
            <button type="submit" className="btn btn-primary px-5! py-2! text-small" disabled={!ready}>
              {busy ? "Sending…" : "Plan it"}
            </button>
          </div>
        </Mandate>

        <div className="mt-5 flex flex-wrap justify-center gap-2">
          {EXAMPLES.map((ex) => (
            <button
              key={ex.label}
              type="button"
              className="rounded-full border border-rule bg-paper px-3.5 py-1.5 text-small text-ink-2 transition-colors hover:border-ink-2/40 hover:text-ink"
              onClick={() => {
                setGoal(ex.goal);
                box.current?.focus();
              }}
            >
              {ex.label}
            </button>
          ))}
        </div>
        <p className="mt-2 text-center text-micro text-mute" aria-live="polite">
          {goal.length > MAX - 100 ? `${goal.length} of ${MAX} characters` : ""}
        </p>
        {error ? (
          <div className="mt-4">
            <Problem
              action={
                watchOnly ? (
                  <Link to="/jobs" className="link font-medium">
                    Watch the jobs on this server
                  </Link>
                ) : undefined
              }
            >
              {error}
            </Problem>
          </div>
        ) : null}
      </form>
    </div>
  );
}

function Check({
  checked,
  onChange,
  label,
  price,
  known,
  hint,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  label: string;
  price?: AmountView;
  known: boolean;
  hint: string;
}) {
  return (
    <label className="inline-flex cursor-pointer items-center gap-2 text-small" title={hint}>
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} className="size-4" />
      <span className="font-medium text-ink">{label}</span>
      <span className="text-mute">{price ? price.display : known ? "no fee" : ""}</span>
      <span className="sr-only">{hint}</span>
    </label>
  );
}
