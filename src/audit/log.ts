import { encode } from "../core/codec.js";

export interface AuditEntry {
  type: string;
  at: string;
  /** Sequence number on the topic, when the log is on Hedera. */
  seq?: number;
  txId?: string;
  link?: string;
}

/**
 * Where receipts go: every plan, card, jury vote and payment. On Hedera this
 * is an HCS topic; in tests and offline runs, memory.
 */
export interface AuditLog {
  readonly topicId?: string;
  readonly link?: string;
  append(type: string, body: Record<string, unknown>): Promise<AuditEntry>;
}

export class MemoryLog implements AuditLog {
  readonly entries: (AuditEntry & { body: Record<string, unknown>; text: string })[] = [];

  async append(type: string, body: Record<string, unknown>): Promise<AuditEntry> {
    const entry = { type, at: new Date().toISOString(), seq: this.entries.length + 1 };
    this.entries.push({ ...entry, body, text: encode({ type, ...body }) });
    return entry;
  }
}
