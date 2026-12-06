import { type ReactNode, useEffect, useState } from "react";
import type { JobStatus } from "../api/types";
import { ago, cx, fullStamp } from "../lib/format";
import { useNow } from "../lib/useNow";
import { AlertIcon, ExternalIcon } from "./Icons";

/** Opens in a new tab, marked as leaving the app. */
export function ExternalLink({ href, children, className }: { href: string; children: ReactNode; className?: string }) {
  return (
    <a href={href} target="_blank" rel="noreferrer" className={cx("link inline-flex items-center gap-1", className)}>
      {children}
      <ExternalIcon size={13} className="shrink-0 opacity-70" />
      <span className="sr-only">(opens in a new tab)</span>
    </a>
  );
}

export const HashScan = ({ href, children = "View on HashScan" }: { href: string; children?: ReactNode }) => (
  <ExternalLink href={href} className="text-small text-ink-2">
    {children}
  </ExternalLink>
);

/** A message from the API or the wallet, shown as written. */
export function Problem({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return (
    <div role="alert" className="flex items-start gap-2 rounded-md border border-stop/30 bg-stop/5 px-3 py-2 text-small text-stop">
      <AlertIcon size={16} className="mt-0.5 shrink-0" />
      <div className="min-w-0 flex-1">
        <p className="break-words">{children}</p>
        {action ? <div className="mt-2">{action}</div> : null}
      </div>
    </div>
  );
}

const STATUS: Record<JobStatus, { label: string; className: string; live?: boolean }> = {
  planning: { label: "Planning", className: "border-ink-2/40 text-ink-2", live: true },
  checking: { label: "Jury checking", className: "border-ink-2/40 text-ink-2", live: true },
  awaiting_signature: { label: "Ready to sign", className: "border-ink bg-ink text-paper" },
  running: { label: "Running", className: "border-seal/50 text-seal", live: true },
  completed: { label: "Completed", className: "border-seal/50 text-seal" },
  failed: { label: "Failed", className: "border-stop/50 text-stop" },
  cancelled: { label: "Cancelled", className: "border-mute/50 text-mute" },
};

export const statusLabel = (status: JobStatus) => STATUS[status].label;

/** Copies the page's address, for sharing a job (through a tunnel, say). */
export function CopyLink({ className }: { className?: string }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(t);
  }, [copied]);
  if (typeof navigator === "undefined" || !navigator.clipboard) return null;
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(window.location.href);
      setCopied(true);
    } catch {
      /* the browser refused; the address bar still has it */
    }
  };
  return (
    <button type="button" className={cx("link text-ink-2 hover:text-ink", className)} onClick={() => void copy()}>
      <span aria-live="polite">{copied ? "Link copied" : "Copy link"}</span>
    </button>
  );
}

export function StatusBadge({ status }: { status: JobStatus }) {
  const s = STATUS[status];
  return (
    <span className={cx("inline-flex items-center gap-1.5 whitespace-nowrap rounded border px-2 py-0.5 text-micro font-bold", s.className)}>
      <span className={cx("inline-block size-1.5 rounded-full bg-current", s.live && "pulse")} aria-hidden />
      {s.label}
    </span>
  );
}

/** "3 minutes ago", kept fresh, with the exact time on hover. */
export function Ago({ iso, className }: { iso: string; className?: string }) {
  const now = useNow(15_000);
  return (
    <time dateTime={iso} title={fullStamp(iso)} className={className}>
      {ago(iso, now)}
    </time>
  );
}

export function Tag({ children, tone = "ink" }: { children: ReactNode; tone?: "ink" | "seal" | "stop" | "caution" | "mute" }) {
  const tones = {
    ink: "border-ink-2/35 text-ink-2",
    seal: "border-seal/40 text-seal",
    stop: "border-stop/40 text-stop",
    caution: "border-caution/40 text-caution",
    mute: "border-mute/40 text-mute",
  };
  return <span className={cx("inline-flex items-center gap-1 whitespace-nowrap rounded border px-1.5 text-micro font-bold", tones[tone])}>{children}</span>;
}

/** A titled block on the desk: no box, a rule above. */
export function Section({ title, aside, children, className }: { title: ReactNode; aside?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={cx("border-t border-rule pt-4", className)}>
      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h2 className="text-h3">{title}</h2>
        {aside}
      </div>
      {children}
    </section>
  );
}

export function Loading({ children = "Loading" }: { children?: ReactNode }) {
  return (
    <p className="flex items-center gap-2 text-ink-2" role="status">
      <span className="pulse inline-block size-2 rounded-full bg-ink-2" aria-hidden />
      {children}
    </p>
  );
}
