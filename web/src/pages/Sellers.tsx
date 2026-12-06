import { useConfig, useSellers } from "../api/hooks";
import type { SellerView } from "../api/types";
import { AlertIcon, ChevronIcon, TickIcon } from "../components/Icons";
import { ExternalLink, Loading, Problem, Tag } from "../components/ui";
import { cx } from "../lib/format";
import { useTitle } from "../lib/useTitle";

const ENS_APP = "https://sepolia.app.ens.domains";

export function Sellers() {
  useTitle("Sellers");
  const { data: sellers, error, isPending } = useSellers();
  const { data: config } = useConfig();

  return (
    <div className="mx-auto max-w-5xl">
      <h1 className="text-h1">Sellers</h1>
      <p className="mt-2 max-w-[62ch] text-line text-ink-2">Any x402 service can sell to Etherate agents.</p>
      {config?.ens ? (
        <p className="mt-2 text-small text-ink-2">
          The directory is read from{" "}
          <ExternalLink href={config.ens.app} className="font-bold text-ink">
            {config.ens.name}
          </ExternalLink>{" "}
          on ENS (Sepolia). Each name vouches for the endpoint behind it.
        </p>
      ) : null}

      <div className="mt-8">
        {isPending ? (
          <Loading>Asking every seller for its terms</Loading>
        ) : error ? (
          <Problem>{error.message}</Problem>
        ) : !sellers?.length ? (
          <p className="text-ink-2">No sellers are listed.</p>
        ) : (
          <ul className="grid gap-x-10 border-t border-rule md:grid-cols-2">
            {sellers.map((s) => (
              <SellerEntry key={s.name} seller={s} ens={Boolean(config?.ens)} />
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

function SellerEntry({ seller: s, ens }: { seller: SellerView; ens: boolean }) {
  const online = s.status === "online";
  return (
    <li className="border-b border-rule py-5">
      <div className="flex items-start justify-between gap-3">
        <h2 className="min-w-0 break-all text-h3">
          {ens || s.ens ? (
            <a href={`${ENS_APP}/${s.name}`} target="_blank" rel="noreferrer" className="link">
              {s.name}
            </a>
          ) : (
            s.name
          )}
        </h2>
        <span className={cx("mt-1.5 flex shrink-0 items-center gap-1.5 text-small font-bold", online ? "text-seal" : "text-mute")}>
          <span className={cx("inline-block size-2 rounded-full", online ? "bg-seal" : "bg-mute")} aria-hidden />
          {online ? "Online" : "Offline"}
        </span>
      </div>

      {s.ens ? (
        s.ens.verified ? (
          <p className="mt-1 flex items-center gap-1.5 text-small font-bold text-seal">
            <TickIcon size={15} />
            verified by ENS
          </p>
        ) : (
          <p className="mt-1 flex items-start gap-1.5 text-small text-stop">
            <AlertIcon size={15} className="mt-0.5 shrink-0" />
            <span>
              <span className="font-bold">endpoint does not match its ENS records</span>
              {s.ens.error ? <span className="block">{s.ens.error}</span> : null}
            </span>
          </p>
        )
      ) : null}

      {s.service ? <p className="mt-2 max-w-[56ch]">{s.service}</p> : null}

      <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-small">
        {s.price ? (
          <>
            <dt className="text-ink-2">Price</dt>
            <dd className="font-bold">{s.price.display} per answer</dd>
            <dt className="text-ink-2">Pays to</dt>
            <dd>
              <code>{s.price.payTo}</code>
            </dd>
          </>
        ) : null}
        <dt className="text-ink-2">Endpoint</dt>
        <dd className="min-w-0 break-all">
          <code>{s.url}</code>
        </dd>
      </dl>

      {s.measurable && s.track ? <Track track={s.track} /> : s.measurable === false ? <p className="mt-3 text-small text-ink-2">Answers can't be measured; a work check can judge them.</p> : null}

      {s.ens && Object.keys(s.ens.records).length ? (
        <details className="disclosure mt-3 text-small">
          <summary className="text-ink-2">
            <ChevronIcon size={14} className="chev" />
            ENS records
          </summary>
          <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
            {Object.entries(s.ens.records).map(([k, v]) => (
              <div key={k} className="contents">
                <dt className="text-ink-2">
                  <code>{k}</code>
                </dt>
                <dd className="min-w-0 break-all">
                  <code>{v}</code>
                </dd>
              </div>
            ))}
          </dl>
        </details>
      ) : null}
    </li>
  );
}

function Track({ track }: { track: NonNullable<SellerView["track"]> }) {
  if (track.score === null) {
    return (
      <p className="mt-3 text-small text-ink-2">
        Track record: no scored answers yet{track.answers ? ` (${track.answers} waiting to be scored)` : ""}.
      </p>
    );
  }
  return (
    <div className="mt-3 max-w-sm">
      <p className="text-small">
        <span className="font-bold">Track record: {track.score.toFixed(2)}</span>{" "}
        <span className="text-ink-2">
          over {track.scored} scored {track.scored === 1 ? "answer" : "answers"}
        </span>
      </p>
      <div className="bar mt-1" role="img" aria-label={`Score ${track.score.toFixed(2)} out of 1`}>
        <span style={{ width: `${Math.max(0, Math.min(1, track.score)) * 100}%` }} />
      </div>
      {track.answers > track.scored ? (
        <p className="mt-1 text-micro text-ink-2">
          <Tag tone="mute">{track.answers - track.scored} waiting</Tag> to be scored against the market
        </p>
      ) : null}
    </div>
  );
}
