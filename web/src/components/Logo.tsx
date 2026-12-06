/**
 * Etherate's mark: one unbroken stroke. The loop of the e is the agent
 * iterating; it runs out into a single line, the one signature, and the dot
 * is where the pen lifts.
 */
export const LOGO_PATH = "M15 33 C26 34.5 40 32.5 43.5 25.5 C46.5 18.5 40 11.5 31 11.5 C20 11.5 13 20 13 30.5 C13 42.5 21.5 50.5 33 50.5 L53 50.5";

export function Logo({ size = 26, className }: { size?: number; className?: string }) {
  return (
    <svg width={size} height={size} viewBox="8 4 56 56" className={className} aria-hidden="true" focusable="false">
      <path d={LOGO_PATH} fill="none" stroke="currentColor" strokeWidth={6} strokeLinecap="round" strokeLinejoin="round" />
      <circle cx="57.5" cy="50.5" r="3.6" fill="var(--color-seal)" />
    </svg>
  );
}
