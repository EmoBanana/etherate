import type { ReactNode } from "react";
import { cx, shortHash, splitLine } from "../lib/format";
import { Seal } from "./Seal";

/** The paper card, with its seal floated top right so the lines wrap around it. */
export function Mandate({
  seal,
  children,
  footer,
  compact = false,
  className,
  as: Tag = "section",
  label,
}: {
  seal: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  compact?: boolean;
  className?: string;
  as?: "section" | "form" | "div";
  label?: string;
}) {
  return (
    <Tag className={cx("mandate", compact ? "px-4 py-4" : "px-5 py-5 sm:px-8 sm:py-7", className)} aria-label={label}>
      <div className="mandate-seal">{seal}</div>
      <div>{children}</div>
      {footer ? <div className={cx("clear-both border-t border-ink/70", compact ? "mt-3 pt-3" : "mt-6 pt-5")}>{footer}</div> : null}
    </Tag>
  );
}

/** The seal of a plan, with its hash beneath like a serial number. */
export function PlanSeal({ hash, size = 112, draw = false }: { hash: string; size?: number; draw?: boolean }) {
  return (
    <>
      <Seal seed={hash} size={size} draw={draw} label={`Seal of plan ${hash}`} />
      <code className="text-[0.6875rem] text-ink-2" title={hash}>
        {shortHash(hash)}
      </code>
    </>
  );
}

/** Before there is a plan: a watermark seal. */
export const BlankSeal = ({ size = 112 }: { size?: number }) => <Seal seed="etherate" size={size} faint />;

/** card.lines in order, exactly as the backend wrote them. */
export function CardLines({ lines, compact = false }: { lines: string[]; compact?: boolean }) {
  return (
    <div>
      {lines.map((line, i) => {
        const [k, v] = splitLine(line);
        const goal = i === 0 && k === "Goal:";
        return (
          <p key={i} className={cx("card-line", compact && "py-1! text-small!")}>
            {k ? <span className="k">{k} </span> : null}
            <span className={cx("v", goal && !compact && "text-[1.3125rem] leading-snug")}>{v}</span>
          </p>
        );
      })}
    </div>
  );
}

/** The lines the agent fills in after its dry runs, shown empty. */
export function PendingLines({ note = "after dry runs" }: { note?: string }) {
  return (
    <div aria-hidden>
      {["At most leaves:", "At least arrives:", "Paid only to:"].map((k) => (
        <p key={k} className="card-line leader text-ink-2/70">
          <span className="k text-ink-2/70!">{k}</span>
          <span className="text-micro italic">{note}</span>
        </p>
      ))}
    </div>
  );
}
