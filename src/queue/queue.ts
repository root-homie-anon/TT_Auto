import type { Db } from '../db/db.js';
import type { Prisma } from '../generated/prisma/client.js';
import {
  JOB_KINDS,
  JOB_LANES,
  type ClaimedJob,
  type EnqueueRequest,
  type JobKind,
  type JobLane,
  type JsonObject,
} from '../shared/types.js';

// SQLite-backed job queue. Cross-process safety comes from SQLite serializing writers:
// claims are compare-and-set (`UPDATE … WHERE status='queued'`), so exactly one claimer wins.

export class QueueError extends Error {
  override name = 'QueueError';
}

/**
 * Throw from a handler when retrying cannot help (listing media missing, vendor rejected the prompt): the job parks
 * on the first failure instead of burning its remaining attempts.
 */
export class PermanentJobError extends Error {
  override name = 'PermanentJobError';
  readonly permanent = true;
}

export function isPermanent(e: unknown): boolean {
  return typeof e === 'object' && e !== null && (e as { permanent?: unknown }).permanent === true;
}

export interface QueueDefaults {
  maxAttempts: number;
  backoffBaseMs: number;
  leaseMs: number;
}

function isKind(k: string): k is JobKind {
  return (JOB_KINDS as readonly string[]).includes(k);
}
function isLane(l: string): l is JobLane {
  return (JOB_LANES as readonly string[]).includes(l);
}

/**
 * Enqueue a job. With a dedupeKey, a job with that key that is still queued absorbs the request:
 * its runAfter is pushed out (debounce) and its payload replaced. A running job does not absorb
 * it, so work that arrives mid-run gets its own follow-up run.
 */
export async function enqueue(
  db: Db,
  req: EnqueueRequest,
  defaults: Pick<QueueDefaults, 'maxAttempts'>,
  now: Date = new Date(),
): Promise<number> {
  if (req.dedupeKey === undefined) return enqueueInTx(db, req, defaults, now);
  return db.$transaction((tx) => enqueueInTx(tx, req, defaults, now));
}

/**
 * Enqueue inside a caller's transaction, so writing results and enqueueing the next job commit
 * together. For dedupe safety the caller's transaction must already have written (or this must
 * be its first statement) — SQLite then holds the write lock for the whole transaction.
 */
export async function enqueueInTx(
  tx: Prisma.TransactionClient,
  req: EnqueueRequest,
  defaults: Pick<QueueDefaults, 'maxAttempts'>,
  now: Date = new Date(),
): Promise<number> {
  const runAfter = new Date(now.getTime() + (req.delayMs ?? 0));
  const payload = req.payload as Prisma.InputJsonValue;

  if (req.dedupeKey !== undefined) {
    const dedupeKey = req.dedupeKey;
    // Write first: the UPDATE takes SQLite's write lock at statement start (even on 0 rows),
    // so a concurrent enqueue of the same key in another process waits instead of racing.
    const bumped = await tx.job.updateMany({
      where: { dedupeKey, status: 'queued' },
      data: { runAfter, payload },
    });
    if (bumped.count > 0) {
      const existing = await tx.job.findFirstOrThrow({
        where: { dedupeKey, status: 'queued' },
        select: { id: true },
      });
      return existing.id;
    }
  }
  const job = await tx.job.create({
    data: {
      kind: req.kind,
      lane: req.lane,
      videoId: req.videoId ?? null,
      payload,
      status: 'queued',
      maxAttempts: req.maxAttempts ?? defaults.maxAttempts,
      runAfter,
      dedupeKey: req.dedupeKey ?? null,
      createdAt: now,
    },
  });
  return job.id;
}

/**
 * Claim the oldest runnable job in a lane, or null if none. Counts as one attempt.
 * With `kinds`, only those kinds are considered — a runner never claims work it can't handle.
 */
export async function claim(
  db: Db,
  lane: JobLane,
  owner: string,
  leaseMs: number,
  now: Date = new Date(),
  kinds?: readonly JobKind[],
): Promise<ClaimedJob | null> {
  for (;;) {
    const next = await db.job.findFirst({
      where: {
        lane,
        status: 'queued',
        runAfter: { lte: now },
        ...(kinds ? { kind: { in: [...kinds] } } : {}),
      },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: { id: true },
    });
    if (!next) return null;

    const won = await db.job.updateMany({
      where: { id: next.id, status: 'queued' },
      data: {
        status: 'running',
        leaseOwner: owner,
        leaseUntil: new Date(now.getTime() + leaseMs),
        startedAt: now,
        attempts: { increment: 1 },
      },
    });
    if (won.count === 0) continue; // another process got it; look again

    const job = await db.job.findUniqueOrThrow({ where: { id: next.id } });
    if (!isKind(job.kind)) throw new QueueError(`job ${job.id} has unknown kind '${job.kind}'`);
    if (!isLane(job.lane)) throw new QueueError(`job ${job.id} has unknown lane '${job.lane}'`);
    return {
      id: job.id,
      kind: job.kind,
      lane: job.lane,
      videoId: job.videoId,
      payload: job.payload as JsonObject,
      attempts: job.attempts,
      maxAttempts: job.maxAttempts,
    };
  }
}

/** Extend a lease. Returns false if this owner no longer holds the job (it was swept). */
export async function heartbeat(
  db: Db,
  jobId: number,
  owner: string,
  leaseMs: number,
  now: Date = new Date(),
): Promise<boolean> {
  const r = await db.job.updateMany({
    where: { id: jobId, leaseOwner: owner, status: 'running' },
    data: { leaseUntil: new Date(now.getTime() + leaseMs) },
  });
  return r.count === 1;
}

export async function complete(
  db: Db,
  jobId: number,
  owner: string,
  now: Date = new Date(),
): Promise<boolean> {
  const r = await db.job.updateMany({
    where: { id: jobId, leaseOwner: owner, status: 'running' },
    data: { status: 'succeeded', finishedAt: now, leaseOwner: null, leaseUntil: null },
  });
  return r.count === 1;
}

export type FailOutcome = 'retry' | 'parked' | 'lost';

/** Record a failure: retry with exponential backoff, or park once attempts are exhausted. */
export async function fail(
  db: Db,
  jobId: number,
  owner: string,
  error: string,
  defaults: Pick<QueueDefaults, 'backoffBaseMs'>,
  now: Date = new Date(),
  permanent = false,
): Promise<FailOutcome> {
  const job = await db.job.findUnique({ where: { id: jobId } });
  if (!job || job.leaseOwner !== owner || job.status !== 'running') return 'lost';

  if (permanent || job.attempts >= job.maxAttempts) {
    const r = await db.job.updateMany({
      where: { id: jobId, leaseOwner: owner, status: 'running' },
      data: {
        status: 'parked',
        lastError: error,
        finishedAt: now,
        leaseOwner: null,
        leaseUntil: null,
      },
    });
    return r.count === 1 ? 'parked' : 'lost';
  }
  const backoff = defaults.backoffBaseMs * 2 ** (job.attempts - 1);
  const r = await db.job.updateMany({
    where: { id: jobId, leaseOwner: owner, status: 'running' },
    data: {
      status: 'queued',
      lastError: error,
      runAfter: new Date(now.getTime() + backoff),
      leaseOwner: null,
      leaseUntil: null,
    },
  });
  return r.count === 1 ? 'retry' : 'lost';
}

/**
 * Hand running jobs back without counting the attempt — graceful shutdown.
 * The job runs again from the start; jobs are idempotent.
 */
export async function release(db: Db, owner: string): Promise<number> {
  const r = await db.job.updateMany({
    where: { leaseOwner: owner, status: 'running' },
    data: { status: 'queued', leaseOwner: null, leaseUntil: null, attempts: { decrement: 1 } },
  });
  return r.count;
}

export interface SweepResult {
  requeued: number;
  parkedIds: number[];
}

/** Recover jobs whose lease expired (their runner crashed or hung). */
export async function sweepExpired(db: Db, now: Date = new Date()): Promise<SweepResult> {
  const expired = await db.job.findMany({
    where: { status: 'running', leaseUntil: { lt: now } },
    select: { id: true, attempts: true, maxAttempts: true },
  });
  const exhausted = expired.filter((j) => j.attempts >= j.maxAttempts).map((j) => j.id);
  const retryable = expired.filter((j) => j.attempts < j.maxAttempts).map((j) => j.id);

  const parked = await db.job.updateMany({
    where: { id: { in: exhausted }, status: 'running', leaseUntil: { lt: now } },
    data: {
      status: 'parked',
      lastError: 'lease expired on final attempt (runner crashed or hung)',
      finishedAt: now,
      leaseOwner: null,
      leaseUntil: null,
    },
  });
  const requeued = await db.job.updateMany({
    where: { id: { in: retryable }, status: 'running', leaseUntil: { lt: now } },
    data: {
      status: 'queued',
      lastError: 'lease expired (runner crashed or hung)',
      leaseOwner: null,
      leaseUntil: null,
    },
  });
  return { requeued: requeued.count, parkedIds: parked.count > 0 ? exhausted : [] };
}
