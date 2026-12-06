# Etherate web

**Your agent iterates. You sign once.**

The frontend: write a goal, watch the agent draft and dry-run its program, read the card, sign it once with MetaMask, and watch the run, the receipts and the settlement. It holds no keys and talks only to the Etherate API (and links to HashScan).

## Run it

```bash
# terminal 1, in the repo root: the API with nothing moving and no keys
npm run paper

# terminal 2
cd web
npm install
npm run dev        # http://localhost:5173
```

Paper mode lets any wallet sign. Switch the backend to `npm start` for the real thing; nothing here changes.

## Configure

Copy `.env.example` to `.env.local`:

| Variable | Default | What it does |
| --- | --- | --- |
| `VITE_API_URL` | `http://localhost:8787` | The Etherate API |
| `VITE_API_TOKEN` | none | Sent as `authorization: Bearer <token>` on `POST /jobs` and `POST /jobs/:id/cancel`, for a backend with `API_TOKEN` set |

Every `VITE_` value is compiled into the bundle, so anyone who loads the built app can read the token.

## Build

```bash
npm run build      # typecheck, then a static site in dist/
npm run preview
```

`dist/` is a single-page app: on a static host, send unknown paths to `index.html` so links like `/jobs/<id>` load.

## Screens

| Path | What it shows |
| --- | --- |
| `/` | New job: the goal, plan check and work check with their prices |
| `/jobs/:id` | One job, live over server-sent events (polling if the stream fails): drafts and the jury while planning, the card and **Sign once**, the run timeline with refusals, then the outcome, the DCA benchmark, sellers paid by quality and the receipts |
| `/jobs` | Every job, with its status |
| `/sellers` | The seller directory, with ENS verification and track records |
| `/dashboard` | Jobs run, completed, what sellers earned and what Etherate earned |
| `/status` | For whoever runs the server: setup warnings, owner, planner, audit topic, jury seats |

## Notes

- `src/api/types.ts` is a copy of the backend's `src/api/types.ts`. After the API changes, run `npm run types:sync`.
- The wallet signs `signing.message` exactly as served, with EIP-191 `personal_sign`. No network or chain switch is involved.
- Amounts are shown as the backend formatted them (`display`); the browser adds nothing up.
- Each card carries a guilloché seal drawn from its plan hash: a different program gets a different seal.
