# Etherate HTTP API

`npm start` serves it on `http://localhost:8787` (set `PORT` to change). `npm run paper` serves the same API with nothing moving and no keys needed: any wallet may sign, and steps carry `detail: "paper: nothing moved"`. JSON in, JSON out. Amounts are strings of smallest units, because bigint does not survive JSON; every amount also has `display`, ready to show. Types are in [`src/api/types.ts`](../src/api/types.ts). Real responses are in [`docs/samples/`](samples).

CORS is open (`*`) unless `CORS_ORIGIN` is set. With `API_TOKEN` set, `POST /jobs` and `POST /jobs/:id/cancel` need `authorization: Bearer <API_TOKEN>` (a plan check costs a fee before anyone signs); reads stay open, and signing is protected by the owner's signature itself. Set it whenever the API is reachable from outside (`PUBLIC_URL`).

## Flow

```
POST /jobs ──> planning ──> checking ──> awaiting_signature ──(POST /jobs/:id/sign)──> running ──> completed
                  │            │               │                                          │
                  └────────────┴───────────────┴──> failed / cancelled <──────────────────┘
```

- **planning**: the planner writes a program; each draft is dry-run in six simulated markets (`attempts` fills up).
- **checking**: only with `planCheck`. Three jurors from different model families read the program and vote, sealed.
- **awaiting_signature**: `card` and `signing` are ready. The owner signs `signing.message` once, before `signing.expiresAt`.
- **running**: the signed program runs for real. `run.steps` fills up; each write has a HashScan `link`.
- **completed / failed**: `run.arrived`, `run.result`, `run.trades`, `run.purchases`, `run.benchmark`, work checks in `jury.work`.

Poll `GET /jobs/:id` every second or two, or listen to `GET /jobs/:id/events`.

## Endpoints

### `GET /health`

`{ "ok": true, "network": "hedera:testnet", "time": "…" }`

### `GET /config`

Network, the owner address that must sign, the agent account, the explorer base, the planner model, the audit topic, the ENS directory name with its records and an ENS app link (when `ENS_DIRECTORY` is set), and the jury seats with check prices. Show `jury.warnings` to the person setting it up. Sample: [`config.json`](samples/config.json).

### `GET /stats`

Totals for a dashboard: jobs, completed jobs, what sellers were paid out of escrow and what was refunded, and what Etherate earned (its cut at settlement, and jury fees).

### `GET /sellers`

The seller agents in the directory, refreshed on each call: name, URL, what they sell, `status` (`online`/`offline`), `price` (with `payTo`), `measurable`, `track` (answers, scored, mean score 0 to 1) for measurable sellers, and `ens` (its records, and `verified`: whether its endpoint matches them) when the directory comes from ENS.

The API also serves each built-in seller under `/sellers/<name>` (for example `/sellers/forecast`): `GET` is its manifest, `POST /sellers/<name>/ask` is the x402 endpoint.

### `POST /jobs`

```json
{ "goal": "Move 30 HBAR into USDC over the next 10 minutes. Consult the sellers first.", "planCheck": true, "workCheck": false }
```

`planCheck` defaults to `true`, `workCheck` to `false`. Their prices are in `/config` (`jury.planCheckPrice`, `jury.workCheckPrice`); a check is paid only when a verdict is given. Answers `202` with the new job (`status: "planning"`). Sample: [`job-planning.json`](samples/job-planning.json).

### `GET /jobs` and `GET /jobs/:id`

All jobs, newest first, or one job. Samples: [`job-awaiting-signature.json`](samples/job-awaiting-signature.json), [`job-running.json`](samples/job-running.json), [`job-completed.json`](samples/job-completed.json).

### `GET /jobs/:id/events`

Server-sent events. Each `data:` line is the full job view, sent on every change. A comment line keeps the connection alive every 15 seconds.

```js
const es = new EventSource(`${API}/jobs/${id}/events`);
es.onmessage = (e) => setJob(JSON.parse(e.data));
```

### `POST /jobs/:id/sign`

```json
{ "signature": "0x…65 bytes…" }
```

The signature is EIP-191 `personal_sign` of `signing.message`, exactly as served, from the address in `/config` `owner`. With wagmi: `signMessageAsync({ message: job.signing.message })`. Answers `200` with the job, now `running`.

| Status | When |
| --- | --- |
| 400 | no `OWNER_ADDRESS` on the server, or the signature is not 65 bytes of hex |
| 401 | the signature is valid but not the owner's signature of this message |
| 409 | the job is not waiting for a signature |
| 410 | the signing request expired; start a new job for fresh quotes |

### `POST /jobs/:id/cancel`

Before the run: the job ends `cancelled`. During the run: the program stops before its next step (a transaction already sent still settles) and the job ends `cancelled`. Sample: [`job-cancelled.json`](samples/job-cancelled.json).

### `GET /treasury`

Etherate's treasury on Bloxchain: `configured`, `ownerSigns` (`wallet` when the owner signs in their own wallet, `server` when this server holds the owner's test key), the `account`, `owner`, `agent`, `balance`, the account's rule as `policy` lines, and `payouts`, newest first, each `allowed` or refused with the protocol's own `reason` and a transaction `link`.

### `POST /treasury/payouts/prepare` and `POST /treasury/payouts/:id/execute`

An owner payout for the owner's wallet: `prepare` with `{ "kind": "signed" }` (a payout the rule allows) or `{ "kind": "token" }` (a token outside the rule) returns `id`, `signer` (the owner), `chain` (for the wallet to switch to) and `typedData`, the EIP-712 payload to sign with `eth_signTypedData_v4` as is. Send the signature to `execute` within ten minutes: `{ "signature": "0x…" }`. The agent sends it and the account decides; the answer is `{ payout, treasury }`.

### `POST /treasury/payouts`

A payout signed on the server: `{ "kind": "agent" }`, the agent paying on its own (the account refuses it), or `signed`/`token` when the server holds the owner's test key. Like starting a job, these need the API token from other machines.

## Errors

Every error is `{ "error": "message" }` with a status code: `400` bad input, `401` wrong signer, `404` unknown job or route, `409` wrong state, `410` expired, `503` no planner configured, `500` anything else. Sample: [`error-401.json`](samples/error-401.json).

## The job view

| Field | What it is |
| --- | --- |
| `attempts` | each draft: `accepted`, and the `reason` a rejected one was rejected |
| `plan` | the accepted program (`code`) and its `hash`, which the signing message names |
| `card.lines` | what the owner reads above the sign button, in order |
| `card.maxOut`, `card.minIn`, `card.recipients` | the same bounds as structured data |
| `card.maxDuration` | how long the plan can wait, when it waits at all |
| `card.scenarios` | the simulated markets the worst case was taken over |
| `jury.plan` | the plan check: `outcome` (`pass`, `fail`, `split`, `insufficient`), `summary`, and each seat's vote, reason and sealed `commit` |
| `jury.work` | work checks of bought answers that cannot be scored against the market |
| `jury.fees` | jury fees paid, with links |
| `signing` | `owner`, `message`, `expiresAt`; then `signedAt` and `by` (`owner` from the web, `local` from the terminal) |
| `run.steps` | every write as it happened: `done`, `refused` (outside the signed card) or `failed`, with `link` |
| `run.trades`, `run.purchases` | swaps and paid answers, with links |
| `run.arrived` | whether the writes that went through guarantee the signed minimums |
| `run.benchmark` | the agent's average sell price against plain DCA over the same window, in basis points |
| `settlement` | for sellers paid through escrow: `waiting` until every answer can be judged (`settleAfter`), then `settled` with each seller's `payouts` (amount, `quality` 0 to 1 and `why`), Etherate's `fee`, the `refund` and the one transfer's `link` |
| `audit` | the Hedera Consensus Service topic and every message written for this job |
