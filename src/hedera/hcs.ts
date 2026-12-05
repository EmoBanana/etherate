import { TopicCreateTransaction, TopicMessageSubmitTransaction, type Client, type PrivateKey } from "@hiero-ledger/sdk";
import type { AuditEntry, AuditLog } from "../audit/log.js";
import type { Network } from "../core/assets.js";
import { encode } from "../core/codec.js";
import { hashscan } from "./ids.js";

export async function createTopic(client: Client, memo: string, submitKey?: PrivateKey): Promise<string> {
  const tx = new TopicCreateTransaction().setTopicMemo(memo);
  if (submitKey) tx.setSubmitKey(submitKey.publicKey);
  const receipt = await (await tx.execute(client)).getReceipt(client);
  if (!receipt.topicId) throw new Error("topic was not created");
  return receipt.topicId.toString();
}

/** The audit log on a Hedera Consensus Service topic: ordered, timestamped, public. */
export class HcsLog implements AuditLog {
  constructor(
    private client: Client,
    readonly topicId: string,
    private network: Network,
    private context: Record<string, unknown> = {},
  ) {}

  get link(): string {
    return hashscan(this.network, "topic", this.topicId);
  }

  /** The same topic, with fields (such as a job id) added to every message. */
  with(context: Record<string, unknown>): HcsLog {
    return new HcsLog(this.client, this.topicId, this.network, { ...this.context, ...context });
  }

  async append(type: string, body: Record<string, unknown>): Promise<AuditEntry> {
    const at = new Date().toISOString();
    const text = encode({ v: 1, type, at, ...this.context, ...body });
    const tx = new TopicMessageSubmitTransaction().setTopicId(this.topicId).setMessage(text).setMaxChunks(20);
    // HCS takes 1 KB per chunk; longer messages go as up to 20 chunks the mirror node joins back up.
    const responses = Buffer.byteLength(text, "utf8") > 1000 ? await tx.executeAll(this.client) : [await tx.execute(this.client)];
    const receipt = await responses[responses.length - 1]!.getReceipt(this.client);
    const txId = responses[0]!.transactionId.toString();
    return {
      type,
      at,
      seq: receipt.topicSequenceNumber ? Number(receipt.topicSequenceNumber.toString()) : undefined,
      txId,
      link: hashscan(this.network, "transaction", txId),
    };
  }
}
