import type { AmountView, StepView } from "../api/types";

/** 0x0adb…e3e0 */
export const shortAddr = (a: string) => (a.length > 12 ? `${a.slice(0, 6)}…${a.slice(-4)}` : a);

/** 0x786b0a…c56595 */
export const shortHash = (h: string) => (h.length > 18 ? `${h.slice(0, 8)}…${h.slice(-6)}` : h);

export const sameAddr = (a?: string, b?: string) => Boolean(a && b && a.toLowerCase() === b.toLowerCase());

/** "At most leaves: 100 HBAR" → ["At most leaves:", "100 HBAR"], for styling only; the text is unchanged. */
export function splitLine(line: string): [string | null, string] {
  const i = line.indexOf(": ");
  if (i <= 0 || i > 48) return [null, line];
  return [line.slice(0, i + 1), line.slice(i + 2)];
}

/** Amounts exactly as the backend formatted them. */
export const displays = (list: AmountView[] | undefined, empty = "nothing") =>
  list && list.length ? list.map((a) => a.display).join(", ") : empty;

/** "refused ask x (0.04 USDC): x would receive more USDC than was signed" → the reason alone. */
export function refusalReason(step: StepView): string {
  const d = step.detail ?? "";
  const exact = `refused ${step.label}: `;
  if (d.startsWith(exact)) return d.slice(exact.length);
  if (d.startsWith("refused ")) {
    const i = d.indexOf(": ");
    if (i > 0) return d.slice(i + 2);
  }
  return d;
}

const timeFmt = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit", second: "2-digit" });
const shortTimeFmt = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
const dateTimeFmt = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const fullFmt = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "medium" });

/** 4:30:14 PM */
export const clock = (iso: string) => timeFmt.format(new Date(iso));
/** 4:30 PM */
export const shortClock = (iso: string) => shortTimeFmt.format(new Date(iso));
/** Dec 6, 4:30 PM */
export const stamp = (iso: string) => dateTimeFmt.format(new Date(iso));
/** For title attributes. */
export const fullStamp = (iso: string) => fullFmt.format(new Date(iso));

const rtf = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" });

/** "just now", "3 minutes ago", "in 12 minutes" */
export function ago(iso: string, now = Date.now()): string {
  const s = Math.round((Date.parse(iso) - now) / 1000);
  const abs = Math.abs(s);
  if (abs < 10) return "just now";
  if (abs < 60) return rtf.format(s, "second");
  if (abs < 3600) return rtf.format(Math.round(s / 60), "minute");
  if (abs < 86_400) return rtf.format(Math.round(s / 3600), "hour");
  return rtf.format(Math.round(s / 86_400), "day");
}

/** "45 seconds", "3 minutes", "1 hour 5 minutes" */
export function span(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} second${s === 1 ? "" : "s"}`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m} minute${m === 1 ? "" : "s"}`;
  const h = Math.floor(m / 60);
  const rest = m % 60;
  return `${h} hour${h === 1 ? "" : "s"}${rest ? ` ${rest} minute${rest === 1 ? "" : "s"}` : ""}`;
}

/** "Valid for 14 minutes", counted up so a fresh request reads as its full window. */
export function validFor(ms: number): string {
  if (ms <= 0) return "Expired";
  if (ms < 60_000) {
    const s = Math.ceil(ms / 1000);
    return `Valid for ${s} second${s === 1 ? "" : "s"}`;
  }
  const m = Math.ceil(ms / 60_000);
  return `Valid for ${m} minute${m === 1 ? "" : "s"}`;
}

export const pretty = (x: unknown) => {
  try {
    return JSON.stringify(x, null, 2) ?? String(x);
  } catch {
    return String(x);
  }
};

export const cx = (...parts: (string | false | null | undefined)[]) => parts.filter(Boolean).join(" ");
