import type { ReactNode } from "react";
import { Link, NavLink } from "react-router";
import { useConfig, usePaperMode } from "../api/hooks";
import { API_ORIGIN } from "../lib/env";
import { cx } from "../lib/format";
import { WalletButton } from "../wallet/WalletButton";
import { Logo } from "./Logo";
import { ExternalLink } from "./ui";

const NAV = [
  { to: "/", label: "New job", end: true },
  { to: "/jobs", label: "Jobs" },
  { to: "/sellers", label: "Sellers" },
  { to: "/dashboard", label: "Dashboard" },
  { to: "/treasury", label: "Treasury" },
];

export function Layout({ children }: { children: ReactNode }) {
  const { data: config } = useConfig();
  const paper = usePaperMode();
  return (
    <div className="flex min-h-dvh flex-col">
      <a href="#main" className="sr-only focus:not-sr-only focus:absolute focus:top-2 focus:left-2 focus:rounded focus:bg-paper focus:px-3 focus:py-2">
        Skip to content
      </a>
      <header className="border-b border-rule">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-x-6 gap-y-3 px-4 py-3 sm:px-6">
          <Link to="/" className="flex items-center gap-2 font-bold tracking-tight" aria-label="Etherate, new job">
            <Logo size={28} className="text-ink" />
            <span className="text-[1.1875rem]">Etherate</span>
          </Link>
          <nav aria-label="Main" className="order-3 -mx-1 flex w-full gap-1 overflow-x-auto sm:order-none sm:w-auto">
            {NAV.map((n) => (
              <NavLink
                key={n.to}
                to={n.to}
                end={n.end}
                className={({ isActive }) =>
                  cx(
                    "rounded px-2.5 py-1 text-small whitespace-nowrap",
                    isActive ? "bg-paper font-bold text-ink shadow-[inset_0_-2px_0_var(--color-ink)]" : "text-ink-2 hover:text-ink",
                  )
                }
              >
                {n.label}
              </NavLink>
            ))}
          </nav>
          <div className="ml-auto flex items-center gap-4">
            {paper ? (
              <Link to="/status" className="rounded border border-caution/50 px-1.5 text-micro font-bold text-caution" title="Nothing moves on any chain">
                Paper mode
              </Link>
            ) : null}
            {config?.audit ? (
              <span className="hidden md:inline">
                <ExternalLink href={config.audit.link} className="text-small text-ink-2">
                  Receipts on Hedera
                </ExternalLink>
              </span>
            ) : null}
            <WalletButton />
          </div>
        </div>
      </header>

      <main id="main" className="mx-auto w-full max-w-6xl flex-1 px-4 py-8 sm:px-6 sm:py-10">
        {children}
      </main>

      <footer className="border-t border-rule">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-4 py-4 text-micro text-ink-2 sm:px-6">
          <p>Your agent iterates. You sign once.</p>
          <p className="flex flex-wrap items-center gap-4">
            <Link to="/status" className="link">
              Status
            </Link>
            <span>
              API <code>{API_ORIGIN}</code>
            </span>
          </p>
        </div>
      </footer>
    </div>
  );
}
