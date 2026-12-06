# Bloxchain feedback

Notes from integrating `@bloxchain/sdk` 2.0.2 and `@bloxchain/contracts` 2.0.0 (the latest on npm when we built this) into Etherate's treasury: a BasicAccount on Base Sepolia that pays out in one token, where the owner signs each payout, the agent executes it, and the account refuses everything else. Code: [`src/blox/treasury.ts`](src/blox/treasury.ts), [`scripts/blox.ts`](scripts/blox.ts).

## What worked well

- **The official address book.** `official-deployed-addresses.json` with `resolveOfficialNetwork`, `getOfficialBasicMint` and `getOfficialAddress` meant we hard-coded no protocol addresses, and the same code resolves Sepolia, Base Sepolia or Arbitrum Sepolia by name or chain id.
- **The reference provisioner.** `scripts/sanity-sdk/provision-account.ts` and its "three locks" (initialize, guard batch, role batch) explained more than the guides did. "Whitelist is not permission" saved us a debugging session.
- **Errors that say what happened.** `explainError` gives the protocol's own names (`SignerNotAuthorized` for the agent paying alone, `TargetNotWhitelisted` for a token outside the policy), and `assertInnerSuccess` catches the case where a transaction mines but the inner operation failed. Both made the refusal demo easy to report honestly.
- **Packaging.** Native ESM with NodeNext loaded under Node 20 with no bundler. Pinned versions and a changelog made it clear what we were on.

## Where we lost time

- **First payout takes three transactions and two batch encodings.** Mint, guard config batch, role config batch, each with an owner-signed meta-transaction. The provisioner does this, but it lives in the repository's scripts, not in the package. An exported `provisionPayoutPolicy({ token, signerRole, executorRole })` would make the common case one call.
- **The wrappers' `abi` is protected.** To simulate `requestAndApproveExecution` ourselves (and get a decoded revert before sending), we merged `ABIS.GuardController` with `ALL_ERROR_ABI`. A public `simulate` option or a public ABI getter would help.
- **Recipient allowlists for ERC-20 payouts.** The guard checks (target, selector), so whitelisting a token permits a transfer to any recipient. The docs say so clearly. For agent payouts, a payee allowlist is the natural policy; the attached-payment path (`executeWithPayment` with `ATTACHED_PAYMENT_RECIPIENT_SELECTOR`) is the way, but the owner is not granted it by default and the grant needs an RBAC batch. A worked "pay only these payees" recipe would be valuable.
- **Mint gas.** A BasicAccount mint uses about 16.2M gas, and the address book gives Sepolia a 100M overlay, while Base Sepolia uses the 2^24 default. It is documented, but it surprised us; a line in the quick start would help first-time integrators pick a network.
- **TypeScript 6 is recommended.** We are on TypeScript 5.9 with `skipLibCheck`, which worked.

## What we would like next

- A packaged provisioner, as above.
- A payee-allowlist policy for ERC-20 payouts as a first-class guard configuration.
- An event or view that lists refused requests, so a dashboard can show what the account blocked without parsing receipts.
