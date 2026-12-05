import { randomBytes } from "node:crypto";
import { recoverMessageAddress, verifyMessage } from "viem";
import type { ChatModel } from "../agent/models.js";
import { draftPlan, type Attempt } from "../agent/planner.js";
import { benchmarkTrades, type Benchmark } from "../agent/benchmark.js";
import { buildScenarios, MARKET_PATHS, type MarketPath, type MarketSnapshot } from "../agent/scenarios.js";
import { recordSnapshot } from "../agent/snapshot.js";
import type { JobStatus } from "../api/types.js";
import type { AuditEntry, AuditLog } from "../audit/log.js";
import type { Network } from "../core/assets.js";
import { cardLines, duration } from "../core/card.js";
import type { Executor } from "../core/executor.js";
import type { DryRun } from "../core/preflight.js";
import { runSigned } from "../core/run.js";
import type { Toolset } from "../core/toolset.js";
import type { Asset, Card, Step } from "../core/types.js";
import type { PriceFeed } from "../demo/prices.js";
import type { Trade } from "../hedera/tools.js";
import { Jury, type Seat, type Verdict } from "../jury/jury.js";
import type { SellerDirectory } from "../market/directory.js";
import type { Purchase } from "../market/tools.js";
import type { TrackRecord } from "../market/track.js";
import { planSettlement, type Deposit, type Settlement, type SettlementPlan, type SettlementStore } from "../market/escrow.js";

export class JobError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export interface JobOptions {
  planCheck: boolean;
  workCheck: boolean;
}

export interface ToolHooks {
  onTrade?: (t: Trade) => void;
  onPurchase?: (p: Purchase) => void;
  /** The live snapshot this job was planned from (paper mode runs against it). */
  snapshot?: MarketSnapshot;
}

/** Fees for jury checks, paid to the jury's account when a verdict is given. */
export interface CheckFees {
  asset: Asset;
  planCheck: bigint;
  workCheck: bigint;
  payTo: string;
  pay(amount: bigint, memo: string): Promise<{ txId: string; link: string }>;
}

/** Sellers that take fees into this escrow are paid by quality, in one transfer, once their answers can be judged. */
export interface EscrowDeps {
  account: string;
  agent: string;
  treasury?: string;
  feeBps: number;
  store: SettlementStore;
  execute(s: Settlement, plan: SettlementPlan): Promise<{ txId: string; link: string }>;
}

export interface JobDeps {
  network: Network;
  executor: Executor;
  /** A fresh toolset whose hooks report this job's trades and purchases. */
  tools(hooks: ToolHooks): Toolset;
  planner?: ChatModel;
  seats: Seat[];
  directory: SellerDirectory;
  snapshot(): Promise<MarketSnapshot>;
  describe(snap: MarketSnapshot): string;
  audit(jobId: string): AuditLog;
  /** Readable name for a recipient account. */
  name(recipient: string): string;
  owner?: `0x${string}`;
  /** Paper mode only: accept any wallet's signature of the message and record it as the owner. */
  anySigner?: boolean;
  feed: PriceFeed;
  track?: TrackRecord;
  fees?: CheckFees;
  escrow?: EscrowDeps;
  maxAttempts?: number;
  signingTtlMs?: number;
  paths?: MarketPath[];
}

export interface PurchaseRecord extends Purchase {
  at: string;
  measurable: boolean;
}

export interface FeeRecord {
  kind: "plan" | "work";
  asset: Asset;
  amount: bigint;
  txId?: string;
  link?: string;
  error?: string;
}

export interface RunRecord {
  startedAt: string;
  finishedAt?: string;
  steps: Step[];
  arrived?: boolean;
  result?: unknown;
  error?: string;
  logs: string[];
  trades: Trade[];
  purchases: PurchaseRecord[];
  benchmark?: Benchmark;
}

export interface Job {
  id: string;
  goal: string;
  status: JobStatus;
  createdAt: string;
  updatedAt: string;
  options: JobOptions;
  attempts: Attempt[];
  code?: string;
  card?: Card;
  cardLines?: string[];
  runs?: DryRun[];
  /** Internal: what the plan was drafted against. */
  snapshot?: MarketSnapshot;
  jury: { plan?: Verdict; work: Verdict[] };
  fees: FeeRecord[];
  signing?: { owner: string; message: string; expiresAt: string; signedAt?: string; signature?: string; by?: "owner" | "local" };
  run?: RunRecord;
  audit: { topicId?: string; link?: string; messages: (Omit<AuditEntry, "txId"> & { error?: string })[] };
  error?: string;
  /** Internal. */
  log: AuditLog;
  chain: Promise<void>;
  abort: AbortController;
}

const now = () => new Date().toISOString();
const msg = (err: unknown) => (err instanceof Error ? err.message : String(err));
const FINAL: JobStatus[] = ["completed", "failed", "cancelled"];

export function signingMessage(args: { id: string; network: string; lines: string[]; jury?: string; planHash: string; expiresAt: string }): string {
  return [
    "Etherate: sign once to run this plan.",
    "",
    ...args.lines,
    ...(args.jury ? [args.jury] : []),
    "",
    `Job: ${args.id}`,
    `Plan: ${args.planHash}`,
    `Network: ${args.network}`,
    `Expires: ${args.expiresAt}`,
  ].join("\n");
}

/**
 * The whole job: plan against dry runs, optional jury plan check, one
 * signature, the signed run under the guard, then work checks, track records
 * and the DCA benchmark. Every step goes to the job's audit trail.
 */
export class JobService {
  private jobs = new Map<string, Job>();
  private listeners = new Set<(job: Job) => void>();

  constructor(readonly deps: JobDeps) {}

  onUpdate(fn: (job: Job) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  create(goal: unknown, options: Partial<JobOptions> = {}): Job {
    const g = typeof goal === "string" ? goal.trim() : "";
    if (!g) throw new JobError(400, "goal is required");
    if (g.length > 500) throw new JobError(400, "goal must be at most 500 characters");
    if (!this.deps.planner) throw new JobError(503, "no planner model is configured; set PLANNER_BASE_URL and PLANNER_MODEL");
    const id = randomBytes(5).toString("hex");
    const inner = this.deps.audit(id);
    const job: Job = {
      id,
      goal: g,
      status: "planning",
      createdAt: now(),
      updatedAt: now(),
      options: { planCheck: options.planCheck ?? true, workCheck: options.workCheck ?? false },
      attempts: [],
      jury: { work: [] },
      fees: [],
      audit: { topicId: inner.topicId, link: inner.link, messages: [] },
      log: inner,
      chain: Promise.resolve(),
      abort: new AbortController(),
    };
    // Every append, the jury's included, is recorded on the job.
    job.log = {
      topicId: inner.topicId,
      link: inner.link,
      append: async (type, body) => {
        try {
          const e = await inner.append(type, body);
          job.audit.messages.push({ type: e.type, at: e.at, seq: e.seq, link: e.link });
          this.touch(job);
          return e;
        } catch (err) {
          job.audit.messages.push({ type, at: now(), error: msg(err) });
          this.touch(job);
          throw err;
        }
      },
    };
    this.jobs.set(id, job);
    void this.plan(job);
    return job;
  }

  get(id: string): Job {
    const j = this.jobs.get(id);
    if (!j) throw new JobError(404, `no job ${id}`);
    return j;
  }

  list(): Job[] {
    return [...this.jobs.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  /** The owner's EIP-191 signature of `signing.message` starts the run. */
  async sign(id: string, signature: unknown): Promise<Job> {
    const job = this.get(id);
    this.assertSignable(job);
    if (typeof signature !== "string" || !/^0x[0-9a-fA-F]{130}$/.test(signature)) throw new JobError(400, "signature must be a 65-byte 0x hex string");
    let owner = this.deps.owner;
    if (!owner && this.deps.anySigner) {
      try {
        owner = await recoverMessageAddress({ message: job.signing!.message, signature: signature as `0x${string}` });
      } catch {
        throw new JobError(400, "the signature does not recover to an address");
      }
      job.signing!.owner = owner;
    }
    if (!owner) throw new JobError(400, "the server has no OWNER_ADDRESS to check signatures against");
    let ok = false;
    try {
      ok = await verifyMessage({ address: owner, message: job.signing!.message, signature: signature as `0x${string}` });
    } catch {
      ok = false;
    }
    if (!ok) throw new JobError(401, "that is not the owner's signature of this job's signing message");
    this.assertSignable(job);
    Object.assign(job.signing!, { signedAt: now(), signature, by: "owner" as const });
    this.log(job, "job.signed", { by: "owner", owner, signature, planHash: job.card!.planHash });
    void this.run(job);
    return job;
  }

  /** Approval from the terminal, by whoever holds the agent's keys. */
  approve(id: string): Job {
    const job = this.get(id);
    this.assertSignable(job);
    Object.assign(job.signing!, { signedAt: now(), by: "local" as const });
    this.log(job, "job.signed", { by: "local", planHash: job.card!.planHash });
    void this.run(job);
    return job;
  }

  cancel(id: string): Job {
    const job = this.get(id);
    if (FINAL.includes(job.status)) throw new JobError(409, `job is already ${job.status}`);
    job.abort.abort();
    if (job.status !== "running") {
      this.setStatus(job, "cancelled");
      this.log(job, "job.cancelled", {});
    }
    return job;
  }

  /** Resolves once the job reaches one of `statuses`. */
  waitFor(id: string, statuses: JobStatus[]): Promise<Job> {
    const job = this.get(id);
    if (statuses.includes(job.status)) return Promise.resolve(job);
    return new Promise((resolve) => {
      const off = this.onUpdate((j) => {
        if (j.id === id && statuses.includes(j.status)) {
          off();
          resolve(j);
        }
      });
    });
  }

  /** Wait until every audit message so far has been written. */
  async flush(id: string): Promise<void> {
    const job = this.get(id);
    let last: Promise<void> | undefined;
    while (last !== job.chain) {
      last = job.chain;
      await last;
    }
  }

  private assertSignable(job: Job) {
    if (job.status !== "awaiting_signature" || !job.signing || !job.card || !job.code) {
      throw new JobError(409, `job is ${job.status}, not waiting for a signature`);
    }
    if (Date.parse(job.signing.expiresAt) < Date.now()) {
      throw new JobError(410, "the signing request expired; start the job again for fresh quotes");
    }
  }

  private touch(job: Job) {
    job.updatedAt = now();
    for (const fn of this.listeners) {
      try {
        fn(job);
      } catch {
        /* a listener's problem is not the job's */
      }
    }
  }

  private setStatus(job: Job, status: JobStatus) {
    job.status = status;
    this.touch(job);
  }

  private log(job: Job, type: string, body: Record<string, unknown>) {
    job.chain = job.chain.then(async () => {
      try {
        await job.log.append(type, body);
      } catch {
        /* recorded on the job by the wrapper */
      }
    });
  }

  private fail(job: Job, err: unknown) {
    if (job.status === "cancelled") return;
    job.error = msg(err);
    this.setStatus(job, "failed");
    this.log(job, "job.failed", { error: job.error });
  }

  private async plan(job: Job) {
    try {
      this.log(job, "job.created", { goal: job.goal, options: job.options, network: this.deps.network });
      const snap = await this.deps.snapshot();
      job.snapshot = snap;
      if (job.abort.signal.aborted) return;
      // Everything the dry runs start from, so anyone can rebuild them from the trail.
      this.log(job, "snapshot", { ...recordSnapshot(snap), paths: (this.deps.paths ?? MARKET_PATHS).map((p) => p.name) });
      const paths = this.deps.paths ?? MARKET_PATHS;
      const draft = await draftPlan({
        model: this.deps.planner!,
        executor: this.deps.executor,
        toolset: this.deps.tools({}),
        goal: job.goal,
        scenarios: buildScenarios(snap, paths),
        context: this.deps.describe(snap),
        maxAttempts: this.deps.maxAttempts ?? 5,
        check: (p) =>
          p.card.maxDurationMs && p.card.maxDurationMs > 6 * 3_600_000 ? `the plan would run for ${duration(p.card.maxDurationMs)}; keep it under 6 hours` : null,
        onAttempt: (a) => {
          job.attempts.push(a);
          this.log(job, "plan.attempt", { n: a.n, accepted: a.accepted, reason: a.reason });
          this.touch(job);
        },
      });
      if (job.abort.signal.aborted) return;
      job.code = draft.code;
      job.card = draft.preflight.card;
      job.runs = draft.preflight.runs;
      job.cardLines = cardLines(job.card, this.deps.name);
      this.log(job, "plan.ready", { planHash: job.card.planHash, code: job.code, card: job.cardLines, bounds: job.card });
      if (job.options.planCheck) await this.planCheck(job);
      if (job.abort.signal.aborted) return;
      const expiresAt = new Date(Date.now() + (this.deps.signingTtlMs ?? 15 * 60_000)).toISOString();
      job.signing = {
        owner: this.deps.owner ?? "",
        expiresAt,
        message: signingMessage({ id: job.id, network: this.deps.network, lines: job.cardLines, jury: job.jury.plan?.summary, planHash: job.card.planHash, expiresAt }),
      };
      this.setStatus(job, "awaiting_signature");
      this.log(job, "card.ready", { planHash: job.card.planHash, card: job.cardLines, jury: job.jury.plan?.summary, expiresAt });
    } catch (err) {
      this.fail(job, err);
    }
  }

  private async planCheck(job: Job) {
    this.setStatus(job, "checking");
    const planHash = job.card!.planHash;
    if (this.deps.seats.length === 0) {
      job.jury.plan = { kind: "plan", subject: planHash, outcome: "insufficient", summary: "Jury: no jurors are configured", seats: [] };
      return;
    }
    const writes = [...new Set((job.runs ?? []).flatMap((r) => r.effects.map((e) => e.label)))].slice(0, 50);
    const verdict = await new Jury(this.deps.seats, job.log).planCheck({ goal: job.goal, planHash, card: job.cardLines!, writes, code: job.code! });
    job.jury.plan = verdict;
    this.touch(job);
    if (verdict.outcome !== "insufficient") await this.payFee(job, "plan");
  }

  private async payFee(job: Job, kind: "plan" | "work") {
    const fees = this.deps.fees;
    if (!fees) return;
    const amount = kind === "plan" ? fees.planCheck : fees.workCheck;
    if (amount <= 0n) return;
    const fee: FeeRecord = { kind, asset: fees.asset, amount };
    job.fees.push(fee);
    try {
      Object.assign(fee, await fees.pay(amount, `etherate ${kind} check ${job.id}`));
      this.log(job, "fee.paid", { kind, asset: fees.asset, amount, to: fees.payTo, txId: fee.txId });
    } catch (err) {
      fee.error = msg(err);
    }
    this.touch(job);
  }

  private async run(job: Job) {
    this.setStatus(job, "running");
    const record: RunRecord = { startedAt: now(), steps: [], logs: [], trades: [], purchases: [] };
    job.run = record;
    const toolset = this.deps.tools({
      snapshot: job.snapshot,
      onTrade: (t) => {
        record.trades.push(t);
        this.touch(job);
      },
      onPurchase: (p) => {
        const measurable = this.manifest(p.seller)?.measurable ?? false;
        record.purchases.push({ ...p, at: now(), measurable });
        this.log(job, "purchase", { seller: p.seller, question: p.question, answer: p.answer, txId: p.settlement?.transaction });
        this.touch(job);
      },
    });
    try {
      const live = await runSigned({
        executor: this.deps.executor,
        toolset,
        card: job.card!,
        code: job.code!,
        signal: job.abort.signal,
        onStep: (s) => {
          record.steps.push(s);
          this.log(job, "step", { ...s });
          this.touch(job);
        },
      });
      record.finishedAt = now();
      record.logs = live.logs;
      record.result = live.value;
      record.error = live.error;
      record.arrived = live.guard.arrived();
      await this.afterRun(job, record);
      const status: JobStatus = job.abort.signal.aborted ? "cancelled" : live.ok ? "completed" : "failed";
      if (!live.ok) job.error = live.error;
      this.setStatus(job, status);
      this.log(job, "job.finished", { status, arrived: record.arrived, error: record.error, result: record.result, benchmark: record.benchmark });
    } catch (err) {
      this.fail(job, err);
    }
  }

  /** Fees paid into our escrow wait there until every answer can be judged. */
  private openSettlement(job: Job, record: RunRecord, judged: Map<PurchaseRecord, { record?: string; due?: number; verdict?: Deposit["verdict"] }>) {
    const esc = this.deps.escrow;
    if (!esc) return;
    const deposits: Deposit[] = [];
    let settleAfter = Date.now();
    for (const p of record.purchases) {
      const s = this.manifest(p.seller)?.settlement;
      if (!s || s.mode !== "escrow" || s.escrow !== esc.account || p.quote.payTo !== esc.account) continue;
      const j = judged.get(p) ?? {};
      if (j.due) settleAfter = Math.max(settleAfter, j.due);
      deposits.push({
        seller: p.seller,
        beneficiary: s.beneficiary,
        asset: p.quote.asset,
        amount: p.quote.amount,
        txId: p.settlement?.transaction || undefined,
        measurable: p.measurable,
        ...(j.record ? { record: j.record } : {}),
        ...(j.verdict ? { verdict: j.verdict } : {}),
      });
    }
    if (deposits.length === 0) return;
    esc.store.add({ job: job.id, status: "waiting", createdAt: Date.now(), settleAfter, escrow: esc.account, agent: esc.agent, treasury: esc.treasury, feeBps: esc.feeBps, deposits });
    this.log(job, "settlement.waiting", { escrow: esc.account, settleAfter: new Date(settleAfter).toISOString(), deposits });
    this.touch(job);
  }

  /**
   * Pay every job whose answers can now all be judged: one atomic transfer
   * per job, sellers by quality, Etherate's cut, the rest refunded.
   */
  async settleDue(nowMs = Date.now()): Promise<Settlement[]> {
    const esc = this.deps.escrow;
    if (!esc) return [];
    const done: Settlement[] = [];
    for (const s of esc.store.waiting(nowMs)) {
      const plan = planSettlement(s, this.deps.track, nowMs);
      if (!plan) continue;
      const job = this.jobs.get(s.job);
      const log = job?.log ?? this.deps.audit(s.job);
      try {
        const { txId } = await esc.execute(s, plan);
        done.push(esc.store.update(s.job, { status: "settled", plan, txId, settledAt: Date.now(), error: undefined })!);
        await log.append("settlement.done", { txId, payouts: plan.payouts, fee: plan.fee, refund: plan.refund }).catch(() => undefined);
      } catch (err) {
        const tries = (s.error?.match(/^try (\d+):/)?.[1] ? Number(s.error.match(/^try (\d+):/)![1]) : 0) + 1;
        esc.store.update(s.job, tries >= 3 ? { status: "failed", plan, error: msg(err) } : { settleAfter: Date.now() + 5 * 60_000, error: `try ${tries}: ${msg(err)}` });
        await log.append("settlement.error", { error: msg(err) }).catch(() => undefined);
      }
      if (job) this.touch(job);
    }
    return done;
  }

  settlement(jobId: string): Settlement | undefined {
    return this.deps.escrow?.store.get(jobId);
  }

  settlements(): readonly Settlement[] {
    return this.deps.escrow?.store.all() ?? [];
  }

  private manifest(seller: string) {
    try {
      return this.deps.directory.get(seller).manifest;
    } catch {
      return undefined;
    }
  }

  /** Measurable answers go on the seller's track record; the rest to the jury when asked. Then escrow and the benchmark. */
  private async afterRun(job: Job, record: RunRecord) {
    const judged = new Map<PurchaseRecord, { record?: string; due?: number; verdict?: Deposit["verdict"] }>();
    for (const p of record.purchases) {
      if (p.measurable && this.deps.track) {
        const r = this.deps.track.add(p.seller, p.answer, Date.parse(p.at), job.id);
        if (r) {
          judged.set(p, { record: r.id, due: r.at + r.horizonMinutes * 60_000 + 60_000 });
          this.log(job, "track.added", { seller: p.seller, record: r.id, kind: r.kind, horizonMinutes: r.horizonMinutes });
          continue;
        }
      }
      if (!job.options.workCheck || this.deps.seats.length === 0) continue;
      const m = this.manifest(p.seller);
      try {
        const v = await new Jury(this.deps.seats, job.log).workCheck({
          seller: p.seller,
          service: m?.service ?? "",
          promised: m?.output ?? "",
          question: p.question,
          input: p.input,
          answer: p.answer,
        });
        job.jury.work.push(v);
        judged.set(p, { verdict: v.outcome });
        this.touch(job);
        if (v.outcome !== "insufficient") await this.payFee(job, "work");
      } catch (err) {
        job.audit.messages.push({ type: "jury.error", at: now(), error: msg(err) });
      }
    }
    this.openSettlement(job, record, judged);
    if (record.trades.length) {
      try {
        const candles = await this.deps.feed.candles(300);
        record.benchmark = benchmarkTrades(record.trades, candles, { from: Date.parse(record.startedAt), to: Date.parse(record.finishedAt ?? now()) }) ?? undefined;
      } catch {
        /* the benchmark is a bonus */
      }
    }
  }
}
