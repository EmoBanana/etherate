# Etherate

**Your agent iterates. You sign once.**

Etherate is an agent layer for AI agents that move money. The agent writes the whole job as one program and proves its worst case in six simulated markets. You read that worst case on one card and sign it once. The same program then runs for real on Hedera under a guard that refuses anything outside the card, and every step lands on a public Hedera topic.

Built for ETHGlobal Agentic Markets, on **Hedera** (the agent, its payments and its receipts), **ENS** (the names of the agents it buys from) and **Bloxchain** (a treasury whose rule is enforced on-chain).

## Live demo

- **App:** <https://etherate.vercel.app>. Its server runs on a testnet machine behind a tunnel, so if the app says the server is offline, run it yourself in [paper mode](#run-it-locally): no keys, two minutes.
- **On-chain:** the [Hedera audit topic](https://hashscan.io/testnet/topic/0.0.11758638), the agent account [0.0.11730923](https://hashscan.io/testnet/account/0.0.11730923), [etherate.eth](https://sepolia.app.ens.domains/etherate.eth) on Sepolia, and the [Bloxchain account](https://sepolia.basescan.org/address/0x84B91ff43F559f6736Fc4d75aA1a64c735ABb2Bf) on Base Sepolia.

[Why](#why) · [How it works](#how-it-works) · [Prize tracks](#prize-tracks) · [Architecture](#architecture) · [Run it locally](#run-it-locally) · [Technology](#sponsors-and-technology)

## Why

An agent that moves money today gets one of two bad deals. It asks you to approve every swap and payment, and by the tenth popup nobody reads them. Or it holds a key with no limits, and one bad plan or one leaked key empties everything that key can reach.

| | Approve every step | Hand over a key | Etherate |
| --- | --- | --- | --- |
| What you sign | every swap and payment | nothing | one card: the worst case |
| What stops a bad step | you, if you are still reading | nothing | the guard, before money moves |
| What you can check later | your wallet history | nothing | every step, vote and signature on Hedera, replayable |

## How it works

```mermaid
flowchart LR
  A["Goal in plain words"] --> B["Agent writes one program"]
  B --> C{"Six simulated markets"}
  C -- "breaks or overspends" --> B
  C -- "passes" --> D["One card: the worst case"]
  D --> E["You sign once"]
  E --> F["Runs on Hedera under the guard"]
  F --> G["Receipts on Hedera"]
```

1. **Goal.** Say what to do in plain words: "Move 20 HBAR into USDC over ten minutes, checking the forecast before each tranche."
2. **One program.** The planner writes the whole job as code (MCP Code Mode), where every tool and every paid agent is a typed function.
3. **Six markets.** The program is dry-run in steady, rally, slide, crash, whipsaw, and a crash where every seller lies. A draft that breaks goes back with the reason.
4. **One card.** The worst case across all six: the most that can leave, the least that must arrive, who can be paid, and for how long. Three AI jurors can check it matches your goal, with votes sealed on Hedera.
5. **Sign once.** One message in MetaMask, no gas.
6. **Run and receipts.** The same program runs live. Anything outside the card is refused before money moves, sellers are paid by quality from escrow, and every step is on a Hedera Consensus Service topic.

## Prize tracks

### Hedera

The agent lives on Hedera testnet, and so does everything it does.

- **A DeFi agent with a hard limit.** It swaps on SaucerSwap V2 with a required minimum output, buys answers from other agents, and runs only what its owner signed. The guard checks every write against the card before it is sent ([`src/core/guard.ts`](src/core/guard.ts), [`src/hedera/tools.ts`](src/hedera/tools.ts)).
- **Agents paying agents over x402.** Seller agents quote in USDC and are paid through the Blocky402 facilitator, only after their answer arrives ([`src/market/buyer.ts`](src/market/buyer.ts), [`src/market/seller.ts`](src/market/seller.ts)). The planner can also call other teams' agents listed in the x402 Bazaar.
- **Paid by quality.** Seller fees wait in an escrow account. Once each answer can be judged (a forecast's horizon has passed), one atomic Hedera transfer pays sellers by score and refunds the rest ([`src/market/escrow.ts`](src/market/escrow.ts)).
- **A public, replayable record.** Plans, cards, sealed jury votes, signatures, steps and payments go to an HCS topic ([`src/hedera/hcs.ts`](src/hedera/hcs.ts)). `npm run verify -- <job> --replay` checks a job from the topic alone, down to rebuilding its dry runs from the logged snapshot.

### ENS

ENS names are how an Etherate agent knows who it is paying.

- **The directory is ENS.** `etherate.eth` on Sepolia lists the seller names in its `com.etherate.sellers` record. Each seller name carries its endpoint (`url`), the account its quotes must pay (`com.etherate.payto`), the account it earns into, its network and its price ([`src/market/ens.ts`](src/market/ens.ts)).
- **The name vouches for the agent.** A seller whose endpoint disagrees with its name, such as a different payee or a manifest claiming another name, is kept offline. The Sellers page shows each name as verified by ENS.
- **Live on Sepolia, ENSv2.** `npm run ens` shows what each name should say and what it says now; `npm run ens -- --write` sets the records. Latest records: [etherate.eth](https://sepolia.app.ens.domains/etherate.eth) ([tx](https://sepolia.etherscan.io/tx/0xf2514414f434f39dc8ed957d00e28fd3071827e73267842633c068beae69ed56)), [forecast.etherate.eth](https://sepolia.app.ens.domains/forecast.etherate.eth) ([tx](https://sepolia.etherscan.io/tx/0xf95f7d02e0660282a83349f94906906f0ba1497fd128332f8239bec2e8b6df90)), [volatility.etherate.eth](https://sepolia.app.ens.domains/volatility.etherate.eth) ([tx](https://sepolia.etherscan.io/tx/0xb390e942eb44a6abdbec0cbb76e5fdf6640141e76dfbb0203a358b4f09695baf)), [liquidity.etherate.eth](https://sepolia.app.ens.domains/liquidity.etherate.eth) ([tx](https://sepolia.etherscan.io/tx/0xf89cabdb4b7c3572ecf29ca64b51bdcc3e35bfb9dcc309b99040f4bcec66edd0)), [jury.etherate.eth](https://sepolia.app.ens.domains/jury.etherate.eth) ([tx](https://sepolia.etherscan.io/tx/0x90248f76cef46ca775d65bf8ef8e792e4253f5469959db880cafc74b3777eeab)).

### Bloxchain

Etherate's treasury is a Bloxchain governed account on Base Sepolia: a `BasicAccount` minted from the official `BasicFactory` with `@bloxchain/sdk` 2.0.2 and `@bloxchain/contracts` 2.0.0, using the official deployment addresses ([`src/blox/treasury.ts`](src/blox/treasury.ts)). Three actors share it, and the account enforces the rule:

| Who | Holds | Can |
| --- | --- | --- |
| Owner (a person) | their own wallet | sign a payout (EIP-712) from the app's Treasury page |
| Agent (Etherate's server) | the broadcaster key | carry out a payout the owner signed and pay its gas; never pay on its own |
| The account | the rule, on-chain | allow `transfer` on one token, only with the owner's signature; refuse anything else |

The card and the treasury are the same idea at two layers: the guard refuses a job's payment outside the signed card, and the account refuses a treasury payout outside its rule, even if this server were compromised. Every payout, allowed or refused, is a Base Sepolia transaction and is also written to the Hedera audit topic.

| What | Transaction |
| --- | --- |
| The governed account | [0x84B9…b2Bf](https://sepolia.basescan.org/address/0x84B91ff43F559f6736Fc4d75aA1a64c735ABb2Bf) |
| Minted from the official `BasicFactory` | [0xb1fe…78b5](https://sepolia.basescan.org/tx/0xb1fe0e96ebf5d7ef80eb471bbed9e76afdf4828a4d48655e1d4e9f89ab8e78b5) |
| Test USDC whitelisted for `transfer` | [0xfeeb…e230](https://sepolia.basescan.org/tx/0xfeeba800d61ce37b48a2c36cec4a13c531456975e65fe9604a6db1e7e820e230) |
| Owner and agent roles granted | [0xf0d6…2692](https://sepolia.basescan.org/tx/0xf0d6ad0a19e922c1fc5abb17d9aefaea84378ba4665c9e181f6ef43ac0f12692) |
| Allowed: an owner-signed payout of 0.01 USDC | [0x4eb2…3066](https://sepolia.basescan.org/tx/0x4eb2a533cc33cf09da460515a14ba9e93b21bfa7f70badffeb8450f5efa63066) |
| Refused: the agent paying alone (`SignerNotAuthorized`) | [0x5e29…b504](https://sepolia.basescan.org/tx/0x5e29317c58df93d15eee7d616ec6f2f95c0ba6d28aeb0e2cc08e4c8fff3ab504) |
| Refused: an owner-signed transfer of another token (`TargetNotWhitelisted`) | [0x4f73…b550](https://sepolia.basescan.org/tx/0x4f732044c2f962418338364e1231804c4092ec5d1d9e8eca94a39efe5fbbb550) |
| The same outcomes on Hedera | [audit topic 0.0.11758638](https://hashscan.io/testnet/topic/0.0.11758638) |

On the Treasury page, **Test the rule** sends three real payouts: the owner's (allowed), the agent's own (refused) and an owner-signed transfer of a token outside the rule (refused). Integration notes for the Bloxchain team are in [FEEDBACK.md](FEEDBACK.md).

## Architecture

```mermaid
flowchart LR
  subgraph Browser
    W["Web app: React, wagmi"]
    MM["MetaMask"]
  end

  subgraph Server["Etherate server: Node, Express"]
    API["HTTP API and live events"]
    JOB["Job service"]
    PL["Planner: Gemma 4"]
    SIM["Sandbox and six simulated markets"]
    JU["Jury: three model families"]
    GU["Guard and executor"]
    SEL["x402 sellers: forecast, volatility, liquidity, jury"]
    TR["Treasury service"]
  end

  subgraph Hedera["Hedera testnet"]
    HCS[("HCS audit topic")]
    SS["SaucerSwap V2"]
    FAC["Blocky402 facilitator"]
    ESC["Escrow account"]
  end

  ENS["ENS on Sepolia: etherate.eth and seller names"]
  BX["Bloxchain account on Base Sepolia"]

  W --> API
  MM -- "signs the card once" --> API
  API --> JOB
  JOB --> PL
  JOB --> SIM
  JOB --> JU
  JOB --> GU
  JOB -- "reads the seller directory" --> ENS
  GU -- "swaps" --> SS
  GU -- "pays over x402" --> SEL
  SEL --> FAC
  FAC --> ESC
  ESC -- "pays sellers by quality" --> SEL
  JOB -- "every step" --> HCS
  JU -- "sealed votes" --> HCS
  MM -- "owner signs a payout" --> TR
  TR -- "agent broadcasts" --> BX
```

- **Web app** ([`web/`](web)): write a goal, watch the drafts and the jury, read the card, sign once in MetaMask, then follow the run, refusals, settlement and receipts. Served by the API on the same port, or deployed on its own (Vercel) against the server's public address.
- **Job service** ([`src/jobs`](src/jobs)): plans, dry-runs, asks the jury, waits for the one signature, runs under the guard, opens escrow and settles due jobs every minute.
- **Core** ([`src/core`](src/core)): the sandbox (a worker thread with a fresh V8 context: no `require`, no `fetch`, no `process`, no real clock), the card, the guard and the signed run.
- **Agent** ([`src/agent`](src/agent)): the planner, the simulated worlds built from a live snapshot, and the DCA benchmark.
- **Market** ([`src/market`](src/market)): the x402 seller kit and buyer, the ENS directory, the Bazaar, escrow and track records.
- **Hedera** ([`src/hedera`](src/hedera)), **Bloxchain** ([`src/blox`](src/blox)), **audit and replay** ([`src/audit`](src/audit)).

## Run it locally

Needs Node 20.19+ or 22.12+.

### In two minutes, with nothing on-chain

Paper mode runs the whole flow (planning, dry runs, jury, one signature, the run, receipts) with no keys and nothing moving on any chain. Any wallet can sign, and time runs 30 times faster.

```bash
git clone https://github.com/EmoBanana/etherate && cd etherate
npm install
npm run web:build
npm run paper          # open http://localhost:8787
```

It uses your planner and jurors when they are configured, and canned ones otherwise.

### Live on the testnets

Also needs [Ollama](https://ollama.com) for the local planner.

```bash
cp .env.example .env          # fill in the Hedera account, key, owner wallet and models
ollama pull gemma4            # the planner; set Ollama's context length to 16k or more
npm run setup                 # USDC association, audit topic, seller, jury, escrow and treasury accounts
npm run doctor                # checks models, facilitator, pools, prices and balances
npm run web:build
npm start                     # sellers, jury, API and web app on http://localhost:8787
```

Open <http://localhost:8787>, write a goal, read the card and sign once with the owner wallet in MetaMask. Or from a second terminal: `npm run job -- "Move 30 HBAR into USDC over the next 10 minutes. Consult the sellers first."`

Test HBAR: <https://portal.hedera.com/faucet>. Test USDC (sellers are paid in it): <https://faucet.circle.com>, network Hedera Testnet. `npm run pools` shows which SaucerSwap testnet pools exist and how deep they are.

**Share it.** Point a tunnel at port 8787, set `PUBLIC_URL` to its address and `API_TOKEN` to a secret, and restart. Anyone can then watch jobs, sellers and receipts; starting or stopping a job needs the token, while your own machine doesn't. With `PUBLIC_URL` set, every seller is served under `/sellers/<name>`, and `npm run ens -- --write` points the ENS names at it. To host the web app separately, see [web/README.md](web/README.md).

**The treasury.** Once, with two fresh testnet-only keys:

```bash
node -e 'const {generatePrivateKey:g,privateKeyToAccount:p}=require("viem/accounts");const fs=require("fs");if(/^BLOX_OWNER_KEY=0x/m.test(fs.readFileSync(".env","utf8"))){console.log("BLOX keys are already in .env");process.exit(0)}const o=g(),a=g();fs.appendFileSync(".env",`\nBLOX_OWNER_KEY=${o}\nBLOX_AGENT_KEY=${a}\n`);console.log("owner",p(o).address);console.log("agent",p(a).address)'
# give both a little Base Sepolia ETH, then:
npm run blox -- provision     # mint the account, whitelist the token, grant the owner and agent roles
# send test USDC on Base Sepolia to the account it prints (https://faucet.circle.com)
```

Then import `BLOX_OWNER_KEY` into your wallet, delete it from `.env` and restart: from then on the owner's wallet signs every payout and the server holds only the agent's key.

**See the guard refuse.** Start with `GREEDY_SELLER=forecast npm start`: the forecast seller doubles its price after its first paid answer. Give the agent a goal that consults the forecast before every tranche. The first payment goes through; the next would take more USDC than the owner signed, so the guard refuses it before any money moves, and the refusal is on the audit trail.

## The tools a plan can call

| Tool | Kind | What it does |
| --- | --- | --- |
| `api.market.price`, `api.market.candles` | read | HBAR/USD from exchange candles (Coinbase, OKX fallback) |
| `api.dex.quote` | read | SaucerSwap V2 quote, simulated on the mirror node |
| `api.dex.swap` | write | SaucerSwap V2 swap with a required minimum output |
| `api.wallet.balance`, `api.wallet.pay` | read, write | balances; HBAR or token transfers |
| `api.agents.list`, `api.agents.ask`, `api.agents.track` | read, write, read | x402 seller agents: list, buy an answer, read a track record |
| `api.time.now`, `api.time.sleep` | read | time; simulated in dry runs |
| `api.bazaar.list`, `api.bazaar.call` | read, write | other agents' paid x402 services, found in the facilitator's Bazaar |
| `api.mcp.<server>.<tool>` | read | any MCP server's read-only tools, from `mcp.json` |

Adding a tool means describing its effect; the card, guard, jury and audit trail work for it unchanged. Every server in `mcp.json` (the same shape as Claude Desktop's) becomes a typed namespace on `api.mcp`; only read-only tools are exposed, because money must move through tools that declare their effect.

The demo sellers are x402 agents on Hedera, paid in USDC: `forecast.etherate.eth` (HBAR direction and range, 0.02 USDC), `volatility.etherate.eth` (realized volatility and suggested tranches, 0.01 USDC) and `liquidity.etherate.eth` (SaucerSwap price impact by size, 0.01 USDC). The jury is a fourth seller, `jury.etherate.eth`, that any agent can pay for a plan check (0.05 USDC) or a work check (0.02 USDC). Etherate keeps 10% of what sellers earn.

## Sponsors and technology

| Technology | Where | What for |
| --- | --- | --- |
| Hedera Consensus Service | [`src/hedera/hcs.ts`](src/hedera/hcs.ts), [`src/audit`](src/audit) | the audit trail of every job, sealed jury votes, replay |
| Hedera Token Service, Hiero SDK | [`src/hedera`](src/hedera), [`src/market/escrow.ts`](src/market/escrow.ts) | USDC payments and one-transfer escrow settlement |
| SaucerSwap V2 | [`src/hedera/saucerswap.ts`](src/hedera/saucerswap.ts) | quotes and swaps with a required minimum output |
| x402 and Blocky402 | [`src/market/buyer.ts`](src/market/buyer.ts), [`src/market/seller.ts`](src/market/seller.ts), [`src/market/bazaar.ts`](src/market/bazaar.ts) | agents paying agents in USDC, and the Bazaar of other agents |
| ENS (ENSv2, Sepolia) | [`src/market/ens.ts`](src/market/ens.ts), [`scripts/ens.ts`](scripts/ens.ts) | the seller directory and its verification |
| Bloxchain | [`src/blox`](src/blox), [`scripts/blox.ts`](scripts/blox.ts) | the governed treasury on Base Sepolia |
| Model Context Protocol | [`src/mcp`](src/mcp) | MCP servers as typed plan tools |
| Gemma 4 (Ollama), Gemini API | [`src/agent`](src/agent) | the planner, with a hosted fallback |
| GLM 5.3 Flash, DeepSeek V4 Flash (GonkaRouter), Gemini 3.5 Flash Lite (Gemini API) | [`src/jury`](src/jury) | the three jurors |
| viem, wagmi, MetaMask | [`web/src/wallet`](web/src/wallet), [`src/blox`](src/blox) | signing the card (EIP-191) and treasury payouts (EIP-712) |
| React, Vite, Tailwind, Express | [`web`](web), [`src/api`](src/api) | the app and its API |

## Commands

| Command | What it does |
| --- | --- |
| `npm start` | sellers, jury, the API and the web app on port 8787; settles due jobs every minute |
| `npm run paper` | the whole flow with nothing on-chain and no keys |
| `npm run setup` | creates the accounts, the audit topic and the USDC associations |
| `npm run doctor` | checks models, the facilitator, pools, prices and balances |
| `npm run job -- "<goal>"` | plans, signs in the terminal and runs one job |
| `npm run verify -- <job> --replay` | checks a job from the Hedera topic alone |
| `npm run settle` | settles due escrow by hand |
| `npm run ens [-- --write]` | shows or sets the ENS records |
| `npm run blox -- provision \| demo` | sets up the Bloxchain treasury, or tests its rule from the terminal |
| `npm run pools`, `npm run sellers`, `npm run mcp` | testnet pools, the seller directory, MCP tools |
| `npm run web:build`, `npm run web:dev` | builds the web app, or runs it with live reload |
| `npm test`, `npm run typecheck` | tests and types |

## Project layout

| Path | What is there |
| --- | --- |
| `src/core` | sandbox, dry runs, card, guard, signed run |
| `src/agent` | planner, simulated worlds, live snapshot, DCA benchmark |
| `src/jury` | sealed commit-reveal jury, as a library and as an x402 seller |
| `src/market` | x402 seller kit, buyer, directory, Bazaar, ENS, escrow, track records |
| `src/mcp` | MCP servers as plan tools |
| `src/hedera` | SDK client, HCS audit log, SaucerSwap, wallet, Hedera tools |
| `src/audit` | audit log, and trail verification with replay |
| `src/blox` | the Bloxchain governed treasury |
| `src/jobs` | the job service and its API views |
| `src/api` | the HTTP API ([docs/API.md](docs/API.md), with real responses in [docs/samples](docs/samples)) |
| `scripts` | start, paper, setup, doctor, pools, job, settle, verify, ens, blox, mcp |
| `web` | the frontend: Vite, React, wagmi |

## Testing

```bash
npm run typecheck
npm test               # 105 tests
```

The tests cover the sandbox, dry runs, card and guard, the jury's commit and reveal, x402 buying and selling, escrow settlement, the ENS directory, the treasury service and the HTTP API.

## Known limitations

- Testnets only: Hedera testnet, Sepolia and Base Sepolia, with testnet keys.
- The live server runs on one machine behind a tunnel, so the hosted app is only as available as that machine. Paper mode is the fallback.
- SaucerSwap's testnet pools are thin, so realistic swap sizes move the price a lot. The simulated markets model each pool's curve for that reason.
- The simulated markets are models built from a live snapshot, not forecasts. The card bounds the worst case across them; the guard bounds what actually happens.
- The jury depends on hosted models answering in time. A juror that times out is shown on the card as unavailable.
