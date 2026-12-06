import { useQueryClient } from "@tanstack/react-query";
import { useRef, useState, type ReactNode } from "react";
import { ApiError, api } from "../api/client";
import { useTreasury } from "../api/hooks";
import type { PayoutView, TreasuryView } from "../api/types";
import { CrossIcon, ShieldIcon, TickIcon } from "../components/Icons";
import { Ago, ExternalLink, Loading, Problem, Section, Tag } from "../components/ui";
import { cx, shortAddr } from "../lib/format";
import { useTitle } from "../lib/useTitle";
import { signPayout } from "../wallet/signPayout";
import { useWallet, walletMessage } from "../wallet/useWallet";

type Kind = PayoutView["kind"];

const TEST: { kind: Kind; title: string; who: string }[] = [
  { kind: "signed", title: "The owner signs a payout", who: "Signed in the owner's wallet, sent by the agent" },
  { kind: "agent", title: "The agent pays on its own", who: "Signed by the agent's key, with no owner signature" },
  { kind: "token", title: "The owner signs a transfer of another token", who: "Signed in the owner's wallet, but outside the rule" },
];

type Step = { state: "idle" | "wallet" | "sending" | "done" | "error"; payout?: PayoutView; error?: string };

/**
 * Etherate's treasury on Bloxchain. The rule lives in the account on-chain: the
 * owner signs each payout, the agent carries it out, and the account refuses
 * anything else. Test the rule from here: every result is a real transaction.
 */
export function Treasury() {
  useTitle("Treasury");
  const { data: t, error, isPending } = useTreasury();
  return (
    <div className="mx-auto max-w-3xl space-y-10">
      <div>
        <h1 className="text-h1">Treasury</h1>
        <p className="mt-2 max-w-[62ch] text-line text-ink-2">
          Etherate's treasury is a Bloxchain account. Its rule is enforced on-chain, not by this server: the owner signs every payout, the agent can only carry out
          what the owner signed, and the account refuses everything else.
        </p>
      </div>
      {isPending ? <Loading>Loading the treasury</Loading> : error ? <Problem>{error.message}</Problem> : t ? <TreasuryBody t={t} /> : null}
    </div>
  );
}

function TreasuryBody({ t }: { t: TreasuryView }) {
  if (!t.configured) {
    return (
      <Section title="Not set up on this server">
        <p className="text-ink-2">{t.setup}</p>
        <Rule policy={t.policy} />
      </Section>
    );
  }
  const network = t.chain?.name ?? t.network;
  return (
    <>
      {t.error ? <Problem>{t.error}</Problem> : null}
      <Section title="Who holds what" aside={t.paper ? <Tag tone="caution">Paper mode: nothing is sent</Tag> : null}>
        <dl className="grid gap-x-6 gap-y-3 sm:grid-cols-[8rem_1fr]">
          <Actor k="Owner" address={t.owner}>
            {t.ownerSigns === "wallet" ? (
              t.paper ? (
                "Signs each payout in their own wallet. In paper mode any wallet can."
              ) : (
                "Signs each payout in their own wallet. This server doesn't hold the owner's key."
              )
            ) : (
              <span className="text-caution">
                Signed by a test key on this server. Import <code>BLOX_OWNER_KEY</code> into your wallet, delete it from <code>.env</code> and restart, so payouts need the owner's wallet.
              </span>
            )}
          </Actor>
          <Actor k="Agent" address={t.agent}>
            Carries out payouts the owner signed and pays their gas. It can't pay on its own.
          </Actor>
          <dt className="text-ink-2">Account</dt>
          <dd className="min-w-0">
            {t.account ? (
              <>
                {t.account.link ? (
                  <ExternalLink href={t.account.link}>
                    <code className="break-all">{t.account.address}</code>
                  </ExternalLink>
                ) : (
                  <code className="break-all">{t.account.address}</code>
                )}
                <p className="text-small text-ink-2">
                  A Bloxchain account on {network}
                  {t.balance ? `, holding ${t.balance}` : ""}. The rule lives here.
                </p>
              </>
            ) : (
              <span className="text-ink-2">Not created yet</span>
            )}
          </dd>
        </dl>
        {t.setup ? <p className="mt-4 text-small text-caution">{t.setup}</p> : null}
      </Section>

      <Section title="The rule">
        <Rule policy={t.policy} />
      </Section>

      <PolicyTest t={t} />

      <Section title="Payouts" aside={<span className="text-small text-ink-2">Each one is also on the Hedera audit trail</span>}>
        {t.payouts.length ? (
          <ul className="divide-y divide-rule border-y border-rule">
            {t.payouts.map((p, i) => (
              <li key={`${p.at}-${i}`} className="grid gap-1 py-3 sm:grid-cols-[1fr_auto] sm:gap-4">
                <div className="min-w-0">
                  <p className="font-bold">{p.label}</p>
                  <p className="text-small text-ink-2">
                    <Ago iso={p.at} />
                    {p.reason ? `, ${p.reason}` : null}
                  </p>
                </div>
                <div className="flex items-center gap-3 sm:justify-end">
                  <Verdict p={p} />
                  {p.link ? <ExternalLink href={p.link} className="text-small text-ink-2">Transaction</ExternalLink> : null}
                </div>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-ink-2">No payouts yet. Test the rule above, or run npm run blox -- demo.</p>
        )}
      </Section>
    </>
  );
}

function PolicyTest({ t }: { t: TreasuryView }) {
  const wallet = useWallet();
  // The test runs across several renders: always sign with the wallet's latest state.
  const walletRef = useRef(wallet);
  walletRef.current = wallet;
  const qc = useQueryClient();
  const [steps, setSteps] = useState<Record<Kind, Step>>({ signed: { state: "idle" }, agent: { state: "idle" }, token: { state: "idle" } });
  const [running, setRunning] = useState(false);
  const ready = Boolean(t.account) && !t.error;

  const set = (kind: Kind, s: Step) => setSteps((prev) => ({ ...prev, [kind]: s }));

  async function one(kind: Kind) {
    try {
      let result: { payout: PayoutView; treasury: TreasuryView };
      if (kind === "agent" || t.ownerSigns === "server") {
        set(kind, { state: "sending" });
        result = await api.treasuryPayout(kind);
      } else {
        set(kind, { state: "wallet" });
        const prepared = await api.prepareTreasuryPayout(kind);
        const signature = await signPayout(walletRef.current, prepared, { anyWallet: t.paper });
        set(kind, { state: "sending" });
        result = await api.executeTreasuryPayout(prepared.id, signature);
      }
      set(kind, { state: "done", payout: result.payout });
      qc.setQueryData(["treasury"], result.treasury);
      return true;
    } catch (err) {
      set(kind, { state: "error", error: err instanceof ApiError ? err.message : walletMessage(err, "sign") });
      return false;
    }
  }

  async function runAll() {
    setRunning(true);
    setSteps({ signed: { state: "idle" }, agent: { state: "idle" }, token: { state: "idle" } });
    for (const s of TEST) {
      if (!(await one(s.kind))) break;
    }
    setRunning(false);
  }

  return (
    <Section
      title="Test the rule"
      aside={
        <button type="button" className="btn btn-primary px-5 py-2 text-small" onClick={() => void runAll()} disabled={!ready || running}>
          {running ? "Testing…" : "Test the rule"}
        </button>
      }
    >
      <p className="mb-4 max-w-[62ch] text-small text-ink-2">
        Three real payouts through the account{t.chain ? ` on ${t.chain.name}` : ""}: one the rule allows and two it must refuse.{" "}
        {t.ownerSigns === "wallet" ? "Your wallet asks you to sign twice." : ""}
      </p>
      <ol className="space-y-3">
        {TEST.map((s, i) => (
          <TestRow key={s.kind} n={i + 1} title={s.title} who={s.who} expected={s.kind === "signed" ? "allowed" : "refused"} step={steps[s.kind]} />
        ))}
      </ol>
    </Section>
  );
}

function TestRow({ n, title, who, expected, step }: { n: number; title: string; who: string; expected: "allowed" | "refused"; step: Step }) {
  const p = step.payout;
  return (
    <li className={cx("rounded-md border px-4 py-3", p ? (p.ok ? "border-seal/40 bg-seal/5" : "border-stop/30 bg-stop/5") : "border-rule bg-paper")}>
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <p className="font-bold">
          <span className="mr-2 text-ink-2">{n}.</span>
          {title}
        </p>
        <span className="text-small text-ink-2">Should be {expected}</span>
      </div>
      <p className="mt-0.5 text-small text-ink-2">{who}</p>
      <div className="mt-2 text-small" aria-live="polite">
        {step.state === "idle" ? <span className="text-ink-2">Waiting</span> : null}
        {step.state === "wallet" ? <span className="pulse text-ink">Check your wallet</span> : null}
        {step.state === "sending" ? <span className="pulse text-ink">Sending to the account</span> : null}
        {step.state === "error" ? <span className="text-stop">{step.error}</span> : null}
        {p ? (
          <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <Verdict p={p} />
            {p.reason ? <span className="text-ink-2">{p.reason}</span> : null}
            {p.link ? <ExternalLink href={p.link}>View the transaction</ExternalLink> : null}
            {p.ok !== (p.expected === "allowed") ? <span className="font-bold text-stop">Not what the rule says: check the account's setup</span> : null}
          </span>
        ) : null}
      </div>
    </li>
  );
}

function Verdict({ p }: { p: PayoutView }) {
  return p.ok ? (
    <span className="inline-flex items-center gap-1 font-bold text-seal">
      <TickIcon size={15} /> Allowed
    </span>
  ) : (
    <span className="inline-flex items-center gap-1 font-bold text-stop">
      <ShieldIcon size={15} /> Refused by the account
    </span>
  );
}

function Rule({ policy }: { policy: string[] }) {
  return (
    <ul className="space-y-2">
      {policy.map((line, i) => (
        <li key={line} className="flex items-start gap-2">
          {i === policy.length - 1 ? <CrossIcon size={16} className="mt-1 shrink-0 text-stop" /> : <TickIcon size={16} className="mt-1 shrink-0 text-seal" />}
          <span>{line}</span>
        </li>
      ))}
    </ul>
  );
}

function Actor({ k, address, children }: { k: string; address?: string; children: ReactNode }) {
  return (
    <>
      <dt className="text-ink-2">{k}</dt>
      <dd className="min-w-0">
        {address ? (
          <code className="break-all" title={address}>
            {shortAddr(address)}
          </code>
        ) : null}
        <p className="text-small text-ink-2">{children}</p>
      </dd>
    </>
  );
}
