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

const REPO = "https://github.com/EmoBanana/etherate";

/** "hedera:testnet" reads as "Hedera testnet". */
const networkName = (n: string) =>
  n
    .split(/[:_-]/)
    .map((w, i) => (i === 0 ? w.charAt(0).toUpperCase() + w.slice(1) : w))
    .join(" ");

export function Layout({ children }: { children: ReactNode }) {
  const { data: config } = useConfig();
  const paper = usePaperMode();
  return (
    <div className="flex min-h-dvh flex-col">
      <a href="#main" className="sr-only focus:not-sr-only focus:absolute focus:top-2 focus:left-2 focus:z-50 focus:rounded focus:bg-paper focus:px-3 focus:py-2">
        Skip to content
      </a>
      <header className="z-30 border-b border-rule bg-desk/80 backdrop-blur-lg md:sticky md:top-0">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-x-4 px-4 sm:px-6 md:gap-x-10">
          <Link to="/" className="flex h-16 items-center gap-2.5" aria-label="Etherate, new job">
            <Logo size={28} className="text-ink" />
            <span className="text-[1.1875rem] font-bold tracking-[-0.025em]">Etherate</span>
          </Link>
          <nav aria-label="Main" className="order-3 -mx-4 w-[calc(100%+2rem)] overflow-x-auto border-t border-rule px-4 md:order-none md:mx-0 md:w-auto md:border-t-0 md:px-0">
            <div className="flex w-max gap-7">
              {NAV.map((n) => (
                <NavLink
                  key={n.to}
                  to={n.to}
                  end={n.end}
                  className={({ isActive }) =>
                    cx(
                      "relative block py-3 text-small font-medium whitespace-nowrap transition-colors md:py-5",
                      "after:absolute after:inset-x-0 after:-bottom-px after:h-0.5 after:rounded-full after:transition-colors",
                      isActive ? "text-ink after:bg-ink" : "text-ink-2 after:bg-transparent hover:text-ink",
                    )
                  }
                >
                  {n.label}
                </NavLink>
              ))}
            </div>
          </nav>
          <div className="ml-auto flex h-16 items-center gap-5">
            {paper ? (
              <Link to="/status" className="hidden items-center gap-2 text-micro font-medium text-caution sm:inline-flex" title="Nothing moves on any chain">
                <span className="size-1.5 rounded-full bg-caution" aria-hidden />
                Paper mode
              </Link>
            ) : config?.network ? (
              <span className="hidden items-center gap-2 text-micro font-medium text-ink-2 lg:inline-flex">
                <span className="size-1.5 rounded-full bg-seal shadow-[0_0_0_3px_rgb(116_211_156/0.18)]" aria-hidden />
                {networkName(config.network)}
              </span>
            ) : null}
            {config?.audit ? (
              <span className="hidden xl:inline">
                <ExternalLink href={config.audit.link} className="text-small text-ink-2 hover:text-ink">
                  Receipts on Hedera
                </ExternalLink>
              </span>
            ) : null}
            <WalletButton />
          </div>
        </div>
      </header>

      <main id="main" className="mx-auto w-full max-w-6xl flex-1 px-4 py-10 sm:px-6 sm:py-16">
        {children}
      </main>

      <footer className="border-t border-rule">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-x-6 gap-y-3 px-4 py-6 text-small text-ink-2 sm:px-6">
          <div className="flex items-center gap-2.5">
            <Logo size={22} className="text-ink" />
            <p>
              <span className="font-semibold text-ink">Etherate.</span> Your agent iterates. You sign once.
            </p>
          </div>
          <p className="flex flex-wrap items-center gap-x-5 gap-y-2">
            <Link to="/status" className="link">
              Status
            </Link>
            <ExternalLink href={REPO} className="link">
              Code
            </ExternalLink>
            <span className="text-micro">
              API <code>{API_ORIGIN}</code>
            </span>
          </p>
        </div>
      </footer>
    </div>
  );
}
