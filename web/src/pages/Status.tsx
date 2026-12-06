import { useQuery } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { api } from "../api/client";
import { useConfig } from "../api/hooks";
import { AlertIcon, TickIcon } from "../components/Icons";
import { ExternalLink, Loading, Problem, Section } from "../components/ui";
import { API_ORIGIN, API_TOKEN } from "../lib/env";
import { clock } from "../lib/format";
import { useTitle } from "../lib/useTitle";

/** For the person running the server: how it is set up, and any setup warnings. */
export function Status() {
  useTitle("Status");
  const { data: config, error, isPending } = useConfig();
  const health = useQuery({ queryKey: ["health"], queryFn: api.health, refetchInterval: 10_000, retry: false });

  return (
    <div className="mx-auto max-w-3xl space-y-10">
      <div>
        <h1 className="text-h1">Status</h1>
        <p className="mt-2 text-line text-ink-2">How this Etherate server is set up. For whoever runs it.</p>
      </div>

      <Section title="API">
        <Rows>
          <Row k="Address">
            <code>{API_ORIGIN}</code>
          </Row>
          <Row k="Health">
            {health.data?.ok ? (
              <span className="inline-flex items-center gap-1.5 font-bold text-seal">
                <TickIcon size={15} /> Answering, {health.data.network}, server time {clock(health.data.time)}
              </span>
            ) : health.error ? (
              <span className="text-stop">{health.error.message}</span>
            ) : (
              "Checking"
            )}
          </Row>
          <Row k="Token">{API_TOKEN ? "Sent on POST /jobs and cancel" : "None set in this build (VITE_API_TOKEN)"}</Row>
        </Rows>
      </Section>

      {isPending ? (
        <Loading>Loading configuration</Loading>
      ) : error ? (
        <Problem>{error.message}</Problem>
      ) : config ? (
        <>
          <Section title="Setup warnings">
            {config.jury.warnings.length ? (
              <ul className="space-y-2">
                {config.jury.warnings.map((w) => (
                  <li key={w} className="flex items-start gap-2 text-caution">
                    <AlertIcon size={16} className="mt-1 shrink-0" />
                    <span>{w}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="flex items-center gap-2 text-seal">
                <TickIcon size={16} /> No setup warnings.
              </p>
            )}
          </Section>

          <Section title="Server">
            <Rows>
              <Row k="Network">{config.network}</Row>
              <Row k="Owner wallet">{config.owner ? <code className="break-all">{config.owner}</code> : "None set (OWNER_ADDRESS)"}</Row>
              <Row k="Agent account">
                {config.agentAccount ? (
                  <ExternalLink href={`${config.explorer}/account/${config.agentAccount}`}>
                    <code>{config.agentAccount}</code>
                  </ExternalLink>
                ) : (
                  "None set"
                )}
              </Row>
              <Row k="Planner">{config.planner ?? "None configured"}</Row>
              <Row k="Audit topic">
                {config.audit ? (
                  <ExternalLink href={config.audit.link}>
                    <code>{config.audit.topicId}</code>
                  </ExternalLink>
                ) : (
                  "None: receipts stay on this server"
                )}
              </Row>
              <Row k="ENS directory">
                {config.ens ? <ExternalLink href={config.ens.app}>{config.ens.name}</ExternalLink> : "Off: sellers come from the server's configuration"}
              </Row>
            </Rows>
          </Section>

          <Section title="Jury">
            <Rows>
              {config.jury.seats.map((s) => (
                <Row key={s.seat} k={s.seat}>
                  <span className="font-bold">{s.model}</span> <span className="text-ink-2">({s.family})</span>
                </Row>
              ))}
              <Row k="Plan check">{config.jury.planCheckPrice?.display ?? "No fee"}</Row>
              <Row k="Work check">{config.jury.workCheckPrice?.display ?? "No fee"}</Row>
            </Rows>
          </Section>
        </>
      ) : null}
    </div>
  );
}

const Rows = ({ children }: { children: ReactNode }) => <dl className="grid gap-x-6 gap-y-2 sm:grid-cols-[11rem_1fr]">{children}</dl>;

function Row({ k, children }: { k: string; children: ReactNode }) {
  return (
    <>
      <dt className="text-ink-2">{k}</dt>
      <dd className="min-w-0">{children}</dd>
    </>
  );
}
