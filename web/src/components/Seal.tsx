import { type CSSProperties, useMemo } from "react";
import { cx } from "../lib/format";

/**
 * A guilloché seal, the engraved rosette of banknotes and cheques, drawn from
 * a seed. Seeded with a plan hash it becomes that program's fingerprint: one
 * character changed in the program, a different seal.
 */

function seedBytes(seed: string): number[] {
  if (/^0x[0-9a-f]{16,}$/i.test(seed)) {
    const hex = seed.slice(2);
    const out: number[] = [];
    for (let i = 0; i + 1 < hex.length; i += 2) out.push(parseInt(hex.slice(i, i + 2), 16));
    return out;
  }
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  const out: number[] = [];
  for (let i = 0; i < 32; i++) {
    h ^= h << 13;
    h >>>= 0;
    h ^= h >>> 17;
    h ^= h << 5;
    h >>>= 0;
    out.push(h & 255);
  }
  return out;
}

type Shape = { kind: "circle"; cx: number; cy: number; r: number } | { kind: "ellipse"; rx: number; ry: number; angle: number };
type Layer = { tone: "seal" | "ink"; width: number; shapes: Shape[] };

const INKS = ["var(--color-ring-blue)", "var(--color-ring-green)", "var(--color-ring-gold)", "var(--color-ring-coral)"];

function design(seed: string, mini: boolean): Layer[] {
  const b = seedBytes(seed);
  const at = (i: number) => b[i % b.length] ?? 0;
  const turn = (i: number) => (at(i) / 255) * Math.PI;

  // Outer band: a chain of small circles riding a ring.
  const outerN = mini ? 18 : 40 + (at(0) % 6) * 4;
  const outerR = 7.5 + (at(1) % 4) * 0.8;
  const outerC = 49 - outerR - 1.2;
  const outer: Shape[] = Array.from({ length: outerN }, (_, i) => {
    const a = turn(2) + (i / outerN) * Math.PI * 2;
    return { kind: "circle", cx: Math.cos(a) * outerC, cy: Math.sin(a) * outerC, r: outerR };
  });

  // Middle: ellipses turned about the centre, the lattice of a lathe.
  const midN = mini ? 6 : 14 + (at(3) % 5) * 2;
  const midRx = outerC - outerR - 1.5;
  const midRy = midRx * (0.18 + (at(4) % 9) * 0.035);
  const mid: Shape[] = Array.from({ length: midN }, (_, i) => ({ kind: "ellipse", rx: midRx, ry: midRy, angle: (turn(5) * 180) / Math.PI + (i * 180) / midN }));

  // Centre: a small rosette of circles.
  const innerN = 10 + (at(6) % 5) * 2;
  const innerR = 4 + (at(7) % 5) * 0.7;
  const innerC = innerR + 1 + (at(8) % 4) * 0.6;
  const inner: Shape[] = Array.from({ length: innerN }, (_, i) => {
    const a = turn(9) + (i / innerN) * Math.PI * 2;
    return { kind: "circle", cx: Math.cos(a) * innerC, cy: Math.sin(a) * innerC, r: innerR };
  });

  const ring: Shape[] = [
    { kind: "circle", cx: 0, cy: 0, r: 49.4 },
    { kind: "circle", cx: 0, cy: 0, r: outerC - outerR - 0.6 },
  ];

  if (mini) {
    // Few, heavier strokes that stay crisp at icon sizes, still set by the seed.
    const n = 5 + (at(3) % 5);
    const ry = 9 + (at(4) % 10);
    const star: Shape[] = Array.from({ length: n }, (_, i) => ({ kind: "ellipse", rx: 40, ry, angle: (turn(5) * 180) / Math.PI + (i * 180) / n }));
    return [
      { tone: "ink", width: 3.4, shapes: [{ kind: "circle", cx: 0, cy: 0, r: 47.5 }] },
      { tone: "seal", width: 2.6, shapes: star },
      { tone: "ink", width: 2.6, shapes: [{ kind: "circle", cx: 0, cy: 0, r: 6 + (at(7) % 6) }] },
    ];
  }
  return [
    { tone: "ink", width: 0.5, shapes: ring },
    { tone: "seal", width: 0.24, shapes: outer },
    { tone: "ink", width: 0.22, shapes: mid },
    { tone: "seal", width: 0.26, shapes: inner },
  ];
}

export function Seal({
  seed,
  size = 112,
  draw = false,
  faint = false,
  mini = false,
  className,
  label,
}: {
  seed: string;
  size?: number;
  /** Draw the strokes in, once (the card is ready). */
  draw?: boolean;
  /** A watermark: the seal before there is a plan. */
  faint?: boolean;
  /** Few strokes, for icon sizes. */
  mini?: boolean;
  className?: string;
  label?: string;
}) {
  const layers = useMemo(() => design(seed, mini), [seed, mini]);
  let n = 0;
  return (
    <svg
      viewBox="-50 -50 100 100"
      width={size}
      height={size}
      className={cx("seal", draw && "seal-draw", faint && "seal-faint", className)}
      style={{ "--seal-size": `${size}px` } as CSSProperties}
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
    >
      {layers.map((layer, li) => (
        <g key={li} fill="none" stroke="var(--color-ink)" strokeWidth={layer.width}>
          {layer.shapes.map((s, si) => {
            const style = { "--i": n++, "--layer": li } as CSSProperties;
            // The engraved lines run through ETHGlobal's four ring colours, like the inks of a banknote.
            const stroke = layer.tone === "seal" ? INKS[(si + li) % INKS.length] : undefined;
            return s.kind === "circle" ? (
              <circle key={n} className="seal-stroke" cx={s.cx} cy={s.cy} r={s.r} pathLength={1} stroke={stroke} style={style} />
            ) : (
              <ellipse key={n} className="seal-stroke" rx={s.rx} ry={s.ry} transform={`rotate(${s.angle})`} pathLength={1} stroke={stroke} style={style} />
            );
          })}
        </g>
      ))}
    </svg>
  );
}
