import { useState } from "react";
import { ApiError, api } from "../../api/client";
import { usePaperMode } from "../../api/hooks";
import type { JobView } from "../../api/types";
import { ChevronIcon } from "../../components/Icons";
import { JuryLine } from "../../components/Jury";
import { CardLines, Mandate, PlanSeal } from "../../components/Mandate";
import { Program } from "../../components/Program";
import { Problem } from "../../components/ui";
import { fullStamp, sameAddr, shortAddr, validFor } from "../../lib/format";
import { useNow } from "../../lib/useNow";
import { useWallet, walletMessage } from "../../wallet/useWallet";
import { Drafts, draftsSummary, useCancel, usePlanAgain } from "./parts";

/** Status awaiting_signature: the card, the jury line, and one signature. */
export function CardScreen({ job, onJob }: { job: JobView; onJob: (j: JobView) => void }) {
  const card = job.card;
  const plan = job.plan;
  if (!card || !plan || !job.signing) return <Problem>This job is waiting for a signature but its card is missing.</Problem>;

  return (
    <div className="mx-auto max-w-3xl">
      <h1 className="text-h2">Your card is ready</h1>
      <p className="mt-2 max-w-[62ch] text-ink-2">This is the worst case. The guard refuses anything outside it, so one signature covers the whole job.</p>

      <Mandate
        className="mt-6"
        label="The card"
        seal={<PlanSeal hash={plan.hash} draw />}
        footer={<SignPanel job={job} onJob={onJob} />}
      >
        <CardLines lines={card.lines} />
        {card.scenarios.length ? (
          <p className="mt-3 text-micro text-ink-2">
            Worst case across:{" "}
            {card.scenarios.map((s, i) => (
              <span key={s}>
                <span className="whitespace-nowrap text-ink">{s}</span>
                {i < card.scenarios.length - 1 ? <span aria-hidden> / </span> : null}
              </span>
            ))}
          </p>
        ) : null}
        {job.jury.plan ? <JuryLine verdict={job.jury.plan} /> : null}
        <Program code={plan.code} hash={plan.hash} />
        <details className="disclosure mt-3">
          <summary className="text-small text-ink">
            <ChevronIcon size={14} className="chev" />
            Show what your wallet signs
          </summary>
          <div className="mt-3 space-y-2">
            <p className="text-micro text-ink-2">
              Your wallet shows this exact text. It names this job, the plan hash and an expiry, so the signature can't start a different program or be used after it lapses.
            </p>
            <pre className="code whitespace-pre-wrap break-words" tabIndex={0} aria-label="The message your wallet signs">
              <code>{job.signing.message}</code>
            </pre>
          </div>
        </details>
      </Mandate>

      {job.attempts.length ? (
        <details className="disclosure mt-5 text-small">
          <summary className="text-ink-2">
            <ChevronIcon size={14} className="chev" />
            {draftsSummary(job.attempts)}
          </summary>
          <div className="mt-3">
            <Drafts attempts={job.attempts} />
          </div>
        </details>
      ) : null}
    </div>
  );
}

function SignPanel({ job, onJob }: { job: JobView; onJob: (j: JobView) => void }) {
  const signing = job.signing!;
  const wallet = useWallet();
  const paper = usePaperMode();
  const now = useNow(1000);
  const [busy, setBusy] = useState<"connect" | "sign" | "send" | null>(null);
  const [error, setError] = useState<string>();
  const [expiredByServer, setExpiredByServer] = useState(false);
  const { cancel, busy: cancelling, error: cancelError } = useCancel(job, onJob);
  const again = usePlanAgain(job);

  const owner = signing.owner;
  const left = Date.parse(signing.expiresAt) - now;
  const expired = left <= 0 || expiredByServer;
  const wrongWallet = Boolean(owner && wallet.address && !sameAddr(wallet.address, owner));

  async function signOnce() {
    setError(undefined);
    let stage: "connect" | "sign" | "send" = "connect";
    const step = (s: typeof stage) => {
      stage = s;
      setBusy(s);
    };
    try {
      step("connect");
      let { account, connector } = await wallet.ensureConnected();
      if (owner && !sameAddr(account, owner)) {
        // MetaMask shows its account list; the owner's account may be among them.
        const chosen = await wallet.chooseAccount(connector, owner);
        if (!chosen) {
          setError(`Connect the owner wallet (${shortAddr(owner)})`);
          return;
        }
        account = chosen;
      }
      step("sign");
      const signature = await wallet.signMessage(signing.message, account, connector);
      step("send");
      onJob(await api.sign(job.id, signature));
    } catch (err) {
      if (err instanceof ApiError) {
        // 401 wrong wallet, 409 not waiting for a signature, 410 expired: shown as the backend wrote them.
        if (err.status === 410) setExpiredByServer(true);
        setError(err.message);
      } else {
        setError(walletMessage(err, stage === "connect" ? "connect" : "sign"));
      }
    } finally {
      setBusy(null);
    }
  }

  const label = busy === "connect" ? "Connecting wallet…" : busy === "sign" ? "Check your wallet…" : busy === "send" ? "Starting the run…" : "Sign once";

  return (
    <div>
      <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
        <button
          type="button"
          className="btn btn-primary w-full px-8 py-3.5 text-h3 sm:w-auto sm:min-w-72"
          onClick={() => void signOnce()}
          disabled={expired || busy !== null}
        >
          {label}
        </button>
        <p className={expired ? "font-bold text-stop" : "text-ink-2"} title={fullStamp(signing.expiresAt)} aria-live="polite">
          {expired ? "This signing request has expired" : validFor(left)}
        </p>
      </div>

      <div className="mt-3 flex flex-wrap items-center justify-between gap-3 text-small">
        <p className="text-ink-2">
          {owner ? (
            <>
              Owner wallet{" "}
              <code className="text-ink" title={owner}>
                {shortAddr(owner)}
              </code>
            </>
          ) : paper ? (
            "Paper mode: any wallet can sign, and becomes the owner of record."
          ) : (
            "The server names no owner wallet."
          )}
          {wallet.address && !wrongWallet ? (
            <>
              {" "}
              Signing as{" "}
              <code className="text-ink" title={wallet.address}>
                {shortAddr(wallet.address)}
              </code>
              .
            </>
          ) : null}
        </p>
        <button type="button" className="link text-ink-2 hover:text-ink" onClick={() => void cancel()} disabled={cancelling}>
          {cancelling ? "Cancelling…" : "Cancel"}
        </button>
      </div>

      {wrongWallet && error !== `Connect the owner wallet (${shortAddr(owner)})` ? (
        <p className="mt-3 font-bold text-stop" role="status">
          Connect the owner wallet ({shortAddr(owner)})
        </p>
      ) : null}

      {error || cancelError ? (
        <div className="mt-3">
          <Problem>{error ?? cancelError}</Problem>
        </div>
      ) : null}

      {expired ? (
        <div className="mt-4 flex flex-wrap items-center gap-3">
          <p className="text-small text-ink-2">Quotes move, so plan again for a fresh card.</p>
          <button type="button" className="btn btn-quiet text-small" onClick={() => void again.planAgain()} disabled={again.busy}>
            {again.busy ? "Planning…" : "Plan again"}
          </button>
          {again.error ? <Problem>{again.error}</Problem> : null}
        </div>
      ) : null}
    </div>
  );
}
