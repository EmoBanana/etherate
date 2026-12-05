# Etherate

Your agent iterates. You sign once.

Agent wallets cap what an agent spends, but not what it gets. A job that needs
several paid agents pays each one separately, win or lose, and a failure halfway
leaves you paying for nothing.

Etherate has the agent write the whole job as one program. The program is
dry-run to work out its worst case, the owner signs that outcome once, and the
same program then runs under those limits.

## Status

Early build. What works today, with tests:

- `src/core/preflight.ts` dry-runs a plan in several market scenarios and
  produces the card the owner signs.
- `src/core/guard.ts` holds a live run to the signed card: a changed payee, a
  raised price or a different program is refused.
- `src/core/executor.ts` runs a plan with nothing in scope except the plan API.

## Develop

    npm install
    npm run typecheck
    npm test
