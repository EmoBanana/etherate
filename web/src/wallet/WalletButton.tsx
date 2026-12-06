import { useEffect, useRef, useState } from "react";
import type { Connector } from "wagmi";
import { cx, shortAddr } from "../lib/format";
import { distinctConnectors, useWallet, walletMessage } from "./useWallet";

/** Header wallet control: connect (choosing a wallet when several are installed), or show and disconnect. */
export function WalletButton() {
  const wallet = useWallet();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent | KeyboardEvent) => {
      if (e instanceof KeyboardEvent ? e.key === "Escape" : !box.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", close);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", close);
    };
  }, [open]);

  const choices = distinctConnectors(wallet.connectors);

  async function connect(choice?: Connector) {
    setBusy(true);
    setError(undefined);
    try {
      await wallet.ensureConnected(choice);
      setOpen(false);
    } catch (err) {
      setError(walletMessage(err, "connect"));
      setOpen(true);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div ref={box} className="relative">
      {wallet.isConnected && wallet.address ? (
        <button
          type="button"
          className="btn btn-quiet py-1.5! text-small"
          aria-expanded={open}
          aria-haspopup="true"
          onClick={() => setOpen((o) => !o)}
          title={wallet.address}
        >
          <span className="inline-block size-2 rounded-full bg-seal" aria-hidden />
          <code>{shortAddr(wallet.address)}</code>
        </button>
      ) : (
        <button
          type="button"
          className="btn btn-primary px-4! py-1.5! text-small"
          disabled={busy}
          aria-expanded={choices.length > 1 ? open : undefined}
          onClick={() => (choices.length > 1 ? setOpen((o) => !o) : void connect())}
        >
          {busy ? "Connecting…" : "Connect wallet"}
        </button>
      )}

      {open ? (
        <div className="absolute right-0 z-20 mt-2 w-72 rounded-xl border border-rule bg-paper p-3 shadow-2xl shadow-black/40">
          {wallet.isConnected && wallet.address ? (
            <>
              <p className="text-micro text-ink-2">Connected with {wallet.connector?.name ?? "your wallet"}</p>
              <code className="mt-1 block break-all text-small">{wallet.address}</code>
              <button
                type="button"
                className="btn btn-quiet mt-3 w-full text-small"
                onClick={() => {
                  wallet.disconnect();
                  setOpen(false);
                }}
              >
                Disconnect
              </button>
            </>
          ) : (
            <>
              {choices.length > 1 ? (
                <>
                  <p className="mb-2 text-micro text-ink-2">Choose a wallet</p>
                  <ul className="space-y-1">
                    {choices.map((c) => (
                      <li key={c.uid}>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void connect(c)}
                          className={cx("flex w-full items-center gap-2 rounded px-2 py-1.5 text-left hover:bg-desk")}
                        >
                          {c.icon ? <img src={c.icon} alt="" className="size-5" /> : <span className="size-5 rounded bg-desk-2" aria-hidden />}
                          <span className="font-bold">{c.name}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                </>
              ) : null}
              {error ? <p className={cx("text-small text-stop", choices.length > 1 && "mt-2")}>{error}</p> : null}
            </>
          )}
        </div>
      ) : null}
    </div>
  );
}
