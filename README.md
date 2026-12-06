# Etherate

**Your agent iterates. You sign once.**

**Live demo:** <https://foam-buggy-squash.ngrok-free.dev>. It's served through a free ngrok tunnel, so ngrok shows a notice first (choose Visit Site). Anyone can watch jobs, sellers and receipts there; starting a job needs the server's token. If the link is offline, `npm run paper` runs the whole flow locally with no keys ([Paper mode](#paper-mode)).

Agent wallets cap what an agent spends, not what it gets. A job that needs several paid agents pays each one separately, win or lose, and a failure halfway pays for nothing. And every step either asks the owner again or runs unchecked.

Etherate has the agent write the whole job as one program, in Code Mode: every tool, MCP server and x402 seller agent is a typed function, and the model writes the program that calls them. Before anything runs, the program is dry-run in six simulated markets, including one where every seller lies. The worst case becomes a short card. The owner signs that card once. The same program, byte for byte, then runs for real under a guard that refuses anything outside the card. Every step lands on a Hedera Consensus Service topic.

```
Goal: Move 30 HBAR into USDC over the next 10 minutes. Consult the sellers first.
At most leaves: 30 HBAR, 0.06 USDC
At least arrives: 1.17 USDC
Paid only to: SaucerSwap, escrow (sellers paid by quality), oracle7.lien.eth
Runs for at most: 10 min
Jury: 3 of 3 say this matches your goal
```

## How it works

1. **Plan.** The planner (Gemma 4 on Ollama, Gemini API as fallback) writes one program against typed declarations of every tool. It is told the live price, balances, pool depth and which sellers quoted.
2. **Dry-run.** The program runs in a sandbox (a worker thread with a fresh V8 context: no `require`, no `fetch`, no `process`, no real clock) against simulated worlds built from live data: steady, rally, slide, crash, whipsaw, and a crash where every seller gives the worst possible answer. Time is simulated, so an hour-long plan dry-runs in milliseconds. A draft that throws, overspends or runs too long goes back to the planner with the reason.
3. **Card.** The worst case across worlds: the most of each asset that can leave, the least that must arrive, who can be paid and how much, and how long it can run.
4. **Jury (optional).** Three jurors from different model families read the program and the card and vote whether it does what the goal says and nothing else. Votes are sealed (hash committed to Hedera before any vote is revealed) and the card shows the tally and any dissent.
5. **Sign once.** The owner signs the card with MetaMask (EIP-191), or approves in the terminal.
6. **Run.** The signed program runs live. Every write declares its effect first; the guard admits it only if the running totals stay inside the card. A different program, a raised seller price or a changed payee is refused.
7. **Settle by quality.** Sellers' fees go into escrow when they answer. Once every answer can be judged (a forecast's horizon has passed), one atomic Hedera transfer pays each seller by quality: measurable answers by their score against the market, others by the jury's work check. Etherate keeps 10% of what sellers earn; what they did not earn goes back to the agent.
8. **Receipts.** The starting snapshot, plans, cards, sealed votes, signatures, every step and every payment go to an HCS topic. `npm run verify -- <job> --replay` checks a job from the public record alone: the plan hash, every sealed vote against its commit and the tally, the owner's signature, every transaction's result on Hedera, and a rebuild of the dry runs from the logged snapshot that must reproduce the signed bounds. Measurable seller answers (forecasts, volatility) are scored against what the market then did, building each seller's track record; plans can read it with `api.agents.track`. Trades are benchmarked against plain DCA over the same window.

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

Adding a tool means describing its effect; the card, guard, jury and audit trail work for it unchanged.

**MCP servers as code.** Every server in `mcp.json` (same shape as Claude Desktop's, stdio or URL) becomes a typed namespace on `api.mcp`, with its JSON schemas turned into TypeScript for the planner. Only read-only tools are exposed unless a server lists `allow`, because money must move through tools that declare their effect. `cp mcp.example.json mcp.json` adds CoinGecko's free MCP server; `npm run mcp` shows which tools plans can call.

## Demo sellers

Three x402 seller agents on Hedera, paid in USDC through a facilitator (Blocky402 by default):

- `forecast.etherate.eth`: HBAR direction and range for the next N minutes, 0.02 USDC
- `volatility.etherate.eth`: realized volatility, regime and suggested tranches, 0.01 USDC
- `liquidity.etherate.eth`: SaucerSwap price impact by size, 0.01 USDC

The jury is a fourth seller (`jury.etherate.eth`) that any agent can pay for a plan check or work check. Payment settles only after an answer is delivered, so a failed answer costs nothing. The three demo sellers take their fees into escrow and are paid by quality when each job settles (`npm start` settles due jobs every minute; `npm run settle` does it by hand).

## Buy from other agents in the x402 Bazaar

Etherate is not a closed market. At plan time it reads the facilitator's x402 Bazaar (Blocky402 lists other teams' paid agents on Hedera testnet), and the planner can call any listed service with `api.bazaar.call({ resource, params })`. Dry runs use each listing's example answer and price; the live call pays that service's own 402 quote, under the same guard and the same single signature, and shows up on the card by the service's name. Set `BAZAAR=off` to plan with our own sellers only.

## Find sellers by ENS name

With `ENS_DIRECTORY` set (for example `etherate.eth` on Sepolia), the seller directory comes from ENS instead of configuration: the root name's `com.etherate.sellers` record lists the seller names, and each seller name carries its endpoint (`url`), the account its quotes must pay (`com.etherate.payto`), the account it earns into (`com.etherate.hedera`), its network and price, and optionally its track record (`com.etherate.track`). The root also names the HCS audit topic (`com.etherate.topic`) and the agent's Hedera account. A seller whose endpoint disagrees with its name (a different payee, or a manifest claiming another name) is kept offline, so the name vouches for the agent behind it.

`npm run ens` shows what each name should say and what it says now; `npm run ens -- --write` sets the records with the owner's Sepolia key (or set them by hand in the ENS app). With `PUBLIC_URL` set, the API serves every seller under `/sellers/<name>`, so one public URL reaches the whole market.

Live on Sepolia (ENSv2 resolver), records set in one transaction per name: [etherate.eth](https://sepolia.app.ens.domains/etherate.eth) ([tx](https://sepolia.etherscan.io/tx/0xdf3fc8a64756d18241a806dad6eb0183b08c61d44a622d65ea243996ccba5ddb)), [forecast.etherate.eth](https://sepolia.app.ens.domains/forecast.etherate.eth) ([tx](https://sepolia.etherscan.io/tx/0xfd30de40abcbbd1a52a9d2ae55eaeeb2a06669e2776b23b7f8fdc815454b403b)), [volatility.etherate.eth](https://sepolia.app.ens.domains/volatility.etherate.eth) ([tx](https://sepolia.etherscan.io/tx/0xd3403bbe16b1a95866fb0dd177bac1cb8bef427061d64a4b31d20602c5e4342c)), [liquidity.etherate.eth](https://sepolia.app.ens.domains/liquidity.etherate.eth) ([tx](https://sepolia.etherscan.io/tx/0x8d56a171f9040a6a097caf980c0412a7f22fefa48885cfb0a0abdd6d9fb3d7bf)), [jury.etherate.eth](https://sepolia.app.ens.domains/jury.etherate.eth) ([tx](https://sepolia.etherscan.io/tx/0x90248f76cef46ca775d65bf8ef8e792e4253f5469959db880cafc74b3777eeab)).

## Treasury on Bloxchain

Etherate's treasury is a Bloxchain governed account (a `BasicAccount` from the official `BasicFactory`, `@bloxchain/sdk` 2.0.2 and `@bloxchain/contracts` 2.0.0, the official deployment addresses) on Base Sepolia. Three parties share authority, and the account itself enforces the rule:

| Who | Holds | Can |
| --- | --- | --- |
| Owner (a person) | their own wallet | sign a payout (EIP-712), from the app's Treasury page |
| Agent (Etherate's server) | the broadcaster key | carry out a payout the owner signed, and pay its gas; never pay on its own |
| The account | the rule, on-chain | allow `transfer` on one token, only with the owner's signature; refuse anything else |

The card's rule and the treasury's are the same idea at two layers: the guard refuses a job's payment outside the signed card, and the Bloxchain account refuses a treasury payout outside its rule, even if this server were compromised. Every payout, allowed or refused, is a transaction on Base Sepolia and is also written to the Hedera audit topic.

Set it up once:

```bash
# two fresh testnet-only keys into .env; prints their addresses
node -e 'const {generatePrivateKey:g,privateKeyToAccount:p}=require("viem/accounts");const fs=require("fs");if(/^BLOX_OWNER_KEY=0x/m.test(fs.readFileSync(".env","utf8"))){console.log("BLOX keys are already in .env");process.exit(0)}const o=g(),a=g();fs.appendFileSync(".env",`\nBLOX_OWNER_KEY=${o}\nBLOX_AGENT_KEY=${a}\n`);console.log("owner",p(o).address);console.log("agent",p(a).address)'
# give both a little Base Sepolia ETH (Coinbase CDP or Alchemy faucet), then:
npm run blox -- provision   # mint the account, whitelist the token, grant the owner and agent roles
# send test USDC on Base Sepolia to the account it prints (https://faucet.circle.com)
```

Live on Base Sepolia:

| What | Transaction |
| --- | --- |
| The governed account | [0x84B9…b2Bf](https://sepolia.basescan.org/address/0x84B91ff43F559f6736Fc4d75aA1a64c735ABb2Bf) |
| Minted from the official `BasicFactory` | [0xb1fe…78b5](https://sepolia.basescan.org/tx/0xb1fe0e96ebf5d7ef80eb471bbed9e76afdf4828a4d48655e1d4e9f89ab8e78b5) |
| Test USDC whitelisted for `transfer` | [0xfeeb…e230](https://sepolia.basescan.org/tx/0xfeeba800d61ce37b48a2c36cec4a13c531456975e65fe9604a6db1e7e820e230) |
| Owner and agent roles granted | [0xf0d6…2692](https://sepolia.basescan.org/tx/0xf0d6ad0a19e922c1fc5abb17d9aefaea84378ba4665c9e181f6ef43ac0f12692) |
| Allowed: an owner-signed payout of 0.01 USDC | [0x4eb2…3066](https://sepolia.basescan.org/tx/0x4eb2a533cc33cf09da460515a14ba9e93b21bfa7f70badffeb8450f5efa63066) |
| Refused: the agent paying alone (`SignerNotAuthorized`) | [0x5e29…b504](https://sepolia.basescan.org/tx/0x5e29317c58df93d15eee7d616ec6f2f95c0ba6d28aeb0e2cc08e4c8fff3ab504) |
| Refused: an owner-signed transfer of a token outside the rule (`TargetNotWhitelisted`) | [0x4f73…b550](https://sepolia.basescan.org/tx/0x4f732044c2f962418338364e1231804c4092ec5d1d9e8eca94a39efe5fbbb550) |
| The same outcomes on Hedera | [audit topic 0.0.11758638](https://hashscan.io/testnet/topic/0.0.11758638) |

Then import `BLOX_OWNER_KEY` into your wallet (MetaMask: Add account, Import account), delete it from `.env` and restart: from then on the owner's wallet signs every payout and the server holds only the agent's key. On the app's **Treasury** page, **Test the rule** sends three real payouts: the owner's (allowed), the agent's own (refused, `SignerNotAuthorized`) and an owner-signed transfer of a token outside the rule (refused, `TargetNotWhitelisted`). `npm run blox -- demo` does the same from the terminal while the owner's key is still in `.env`. Integration notes are in [FEEDBACK.md](FEEDBACK.md).

## Run it (macOS)

Needs Node 20.19+ or 22.12+ (the web build needs it), and Ollama for local models.

```bash
git clone https://github.com/EmoBanana/etherate && cd etherate
npm install
cp .env.example .env          # fill in the account, key, owner and models
ollama pull gemma4            # the planner; set Ollama's context length to 16k or more (app settings, or OLLAMA_CONTEXT_LENGTH=16384)
npm run setup                 # USDC association, audit topic, seller, jury, escrow and treasury accounts
npm run doctor                # checks models, facilitator, pools, prices and balances
npm run web:build             # once: builds the web app, which the API then serves
npm start                     # sellers, jury, the API and the web app on http://localhost:8787
```

Open <http://localhost:8787>, write a goal, read the card and sign once with the owner wallet in MetaMask. Or, from a second terminal:

```bash
npm run job -- "Move 30 HBAR into USDC over the next 10 minutes. Consult the sellers first."
```

To share it, point a tunnel at port 8787, set `PUBLIC_URL` to the tunnel's address and `API_TOKEN` to a secret, and restart. Through the link anyone can watch jobs, sellers and receipts; starting or stopping a job there needs the token, while this machine itself doesn't.

Test HBAR: <https://portal.hedera.com/faucet>. Test USDC (sellers are paid in it): <https://faucet.circle.com>, network Hedera Testnet. `npm run pools` shows which SaucerSwap testnet pools exist and how deep they are.

## See the guard refuse

Start the sellers with `GREEDY_SELLER=forecast npm start`: the forecast seller doubles its price after its first paid answer. Give the agent a goal that consults the forecast before every tranche. The first payment goes through; the next one would take more USDC than the owner signed, so the guard refuses it before any money moves, the step shows as refused with the reason, and the refusal is on the audit trail.

## Paper mode

`npm run paper` runs the whole flow (planning, dry runs, jury, one signature, the run, receipts) with nothing moving on any chain and no keys. It uses your planner and jurors when they are configured, and canned ones otherwise; any wallet may sign. Time runs 30 times faster (`PAPER_SPEED`). It is the quickest way to try goals before spending testnet funds, and what the frontend can build against.

## Web app

The frontend is in [`web/`](web): write a goal, watch the drafts and the jury, read the card, sign once with MetaMask, then follow the run, the refusals, the settlement and the receipts.

```bash
npm run web:build     # once, and after changing web/
npm run paper         # or npm start: the app is on http://localhost:8787
npm run web:dev       # while working on it: live reload on http://localhost:5173, against the API on 8787
```

The API serves the built app from `web/dist`, its pages included (`/jobs/<id>` opens the app in a browser and returns JSON to the app). More in [web/README.md](web/README.md).

## Develop

```bash
npm run typecheck
npm test
```

The HTTP API is documented in [docs/API.md](docs/API.md), with real responses in [docs/samples](docs/samples).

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
| `src/api` | the HTTP API |
| `src/paper.ts` | paper mode |
| `scripts` | start, paper, setup, doctor, pools, job, settle, verify, ens, blox, mcp |
| `web` | the frontend: Vite, React, wagmi |
