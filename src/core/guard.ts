import { formatAmount } from "./assets.js";
import { totals } from "./card.js";
import type { Card, Effect } from "./types.js";

export class OutsideSignedCard extends Error {}

/**
 * Holds a live run to the signed card. Every write is admitted here before
 * it acts; anything that would exceed the card is refused and recorded.
 * This mirrors, off-chain, what the on-chain limits enforce.
 */
export class Guard {
  readonly admitted: Effect[] = [];
  /** Admitted writes that then went through. Failed ones still count against the caps above. */
  readonly completed: Effect[] = [];
  readonly refused: { effect: Effect; reason: string }[] = [];

  constructor(readonly card: Card) {}

  admit = (e: Effect): void => {
    const reason = this.check(e);
    if (reason) {
      this.refused.push({ effect: e, reason });
      throw new OutsideSignedCard(`refused ${e.label}: ${reason}`);
    }
    this.admitted.push(e);
  };

  private check(e: Effect): string | null {
    const t = totals([...this.admitted, e]);
    for (const [asset, v] of Object.entries(t.out)) {
      const cap = this.card.maxOut[asset] ?? 0n;
      if (v > cap) return `more ${asset} would leave than was signed (${formatAmount(asset, v)} > ${formatAmount(asset, cap)})`;
    }
    for (const [to, m] of Object.entries(t.recipients)) {
      const allowed = this.card.recipients[to];
      if (!allowed) return `${to} is not a signed recipient`;
      for (const [asset, v] of Object.entries(m)) {
        if (v > (allowed[asset] ?? 0n)) return `${to} would receive more ${asset} than was signed`;
      }
    }
    return null;
  }

  complete = (e: Effect): void => {
    this.completed.push(e);
  };

  /** Did the writes that went through guarantee at least the signed minimums? */
  arrived(): boolean {
    const t = totals(this.completed);
    return Object.entries(this.card.minIn).every(([a, v]) => (t.in[a] ?? 0n) >= v);
  }
}
