import { ChevronIcon } from "./Icons";

/** The accepted program, collapsed: nobody should need to read it to sign. */
export function Program({ code, hash }: { code: string; hash: string }) {
  return (
    <details className="disclosure mt-4">
      <summary className="text-small text-ink">
        <ChevronIcon size={14} className="chev" />
        Show the program
      </summary>
      <div className="mt-3 space-y-2">
        <p className="text-micro text-ink-2">
          Plan hash <code className="break-all text-ink">{hash}</code>. The signature covers this hash, so the program that runs is this one, byte for byte.
        </p>
        <pre className="code max-h-[28rem]" tabIndex={0} aria-label="The program">
          <code>{code}</code>
        </pre>
      </div>
    </details>
  );
}
