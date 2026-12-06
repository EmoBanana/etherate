import { Logo } from "./Logo";

/**
 * The Etherate mark inside four orbits in ETHGlobal's ring colours: the agent
 * going round and round its plan, the owner's line running out of the loop.
 * Each arc draws once on load.
 */
const ARCS = [
  { d: "M 14 120 A 106 46 0 0 1 226 120", rotate: 45, color: "var(--color-ring-green)" },
  { d: "M 14 120 A 106 46 0 0 1 226 120", rotate: -45, color: "var(--color-ring-gold)" },
  { d: "M 226 120 A 106 46 0 0 1 14 120", rotate: 45, color: "var(--color-ring-coral)" },
  { d: "M 226 120 A 106 46 0 0 1 14 120", rotate: -45, color: "var(--color-ring-blue)" },
];

export function Orbit({ size = 220, className }: { size?: number; className?: string }) {
  return (
    <div className={className} style={{ width: size, height: size, position: "relative" }} aria-hidden>
      <svg viewBox="0 0 240 240" width={size} height={size} fill="none">
        <g strokeWidth={9} strokeLinecap="round">
          {ARCS.map((a, i) => (
            <path key={i} className="orbit-arc" d={a.d} pathLength={100} stroke={a.color} transform={`rotate(${a.rotate} 120 120)`} />
          ))}
        </g>
      </svg>
      <div style={{ position: "absolute", inset: 0, display: "grid", placeItems: "center" }}>
        <Logo size={Math.round(size * 0.4)} className="text-ink" />
      </div>
    </div>
  );
}
