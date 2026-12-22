import { randomBytes } from 'node:crypto';
import { hostname } from 'node:os';
import { setTimeout as sleep } from 'node:timers/promises';
import type { Config } from '../config/load.js';
import type { Db } from '../db/db.js';
import { JOB_LANES, type ClaimedJob, type JobKind, type JobLane } from '../shared/types.js';
import type { HandlerMap } from './handlers.js';
import { claim, complete, fail, heartbeat, isPermanent, release, sweepExpired } from './queue.js';

// Thin dispatcher: claims jobs per lane and hands them to the owning worker's handler.
// No domain logic lives here.

export interface RunnerHooks {
  /** A job exhausted its attempts. The caller flags the video and alerts. */
  onParked: (jobId: number, videoId: string | null, error: string) => Promise<void>;
  log: (msg: string) => void;
}

export interface Runner {
  readonly owner: string;
  /** Stop claiming, abort running jobs, release their leases. */
  stop: () => Promise<void>;
  /** Stop claiming and let running jobs finish (used to apply new settings without losing work). */
  drain: () => Promise<void>;
  /** Resolves when every lane loop has exited. */
  done: Promise<void>;
}

export function startRunner(
  db: Db,
  config: Config,
  handlers: HandlerMap,
  hooks: RunnerHooks,
): Runner {
  const owner = `${hostname()}:${process.pid}:${randomBytes(3).toString('hex')}`;
  const leaseMs = config.queue.lease_s * 1000;
  const backoffBaseMs = config.queue.backoff_base_s * 1000;
  const stopping = new AbortController();
  const draining = new AbortController();
  /** Wakes idle loops on either stop or drain; only `stopping` aborts running jobs. */
  const idle = AbortSignal.any([stopping.signal, draining.signal]);
  const running = new Map<number, AbortController>();
  const kinds = Object.keys(handlers) as JobKind[];

  const execute = async (job: ClaimedJob): Promise<void> => {
    const jobAbort = new AbortController();
    running.set(job.id, jobAbort);
    const beat = setInterval(
      () => {
        heartbeat(db, job.id, owner, leaseMs)
          .then((held) => {
            if (!held) {
              hooks.log(`job ${job.id} lease lost; aborting`);
              jobAbort.abort();
            }
          })
          .catch((e: unknown) => hooks.log(`heartbeat ${job.id} failed: ${String(e)}`));
      },
      Math.max(1000, Math.floor(leaseMs / 3)),
    );

    // Progress is written at most every 2 s; the last value is flushed when the job ends.
    let pending: { progress: number | null; progressText: string | null } | null = null;
    let lastWrite = 0;
    const flushProgress = async (): Promise<void> => {
      if (!pending) return;
      const data = pending;
      pending = null;
      lastWrite = Date.now();
      await db.job
        .updateMany({ where: { id: job.id, leaseOwner: owner, status: 'running' }, data })
        .catch(() => undefined);
    };
    const progress = (fraction: number | null, text?: string): void => {
      pending = {
        progress: fraction === null ? null : Math.min(1, Math.max(0, fraction)),
        progressText: text ?? null,
      };
      if (Date.now() - lastWrite >= 2000) void flushProgress();
    };
    const progressTimer = setInterval(() => void flushProgress(), 2000);

    try {
      const handler = handlers[job.kind];
      if (!handler) throw new Error(`no handler registered for kind '${job.kind}'`);
      hooks.log(`job ${job.id} ${job.kind} start (attempt ${job.attempts}/${job.maxAttempts})`);
      await db.job.updateMany({
        where: { id: job.id, leaseOwner: owner },
        data: { progress: null, progressText: null },
      });
      await handler(job, {
        db,
        config,
        signal: AbortSignal.any([jobAbort.signal, stopping.signal]),
        progress,
      });
      clearInterval(progressTimer);
      await flushProgress();
      await complete(db, job.id, owner);
      hooks.log(`job ${job.id} ${job.kind} succeeded`);
    } catch (e) {
      if (stopping.signal.aborted) return; // stop() releases the lease; not a failure
      const msg =
        e instanceof Error ? (isPermanent(e) ? e.message : `${e.name}: ${e.message}`) : String(e);
      const outcome = await fail(
        db,
        job.id,
        owner,
        msg,
        { backoffBaseMs },
        new Date(),
        isPermanent(e),
      );
      hooks.log(`job ${job.id} ${job.kind} failed (${outcome}): ${msg}`);
      if (outcome === 'parked') await hooks.onParked(job.id, job.videoId, msg);
    } finally {
      clearInterval(beat);
      clearInterval(progressTimer);
      running.delete(job.id);
    }
  };

  const laneLoop = async (lane: JobLane): Promise<void> => {
    while (!idle.aborted) {
      let job: ClaimedJob | null = null;
      try {
        job = await claim(db, lane, owner, leaseMs, new Date(), kinds);
      } catch (e) {
        hooks.log(`claim on lane ${lane} failed: ${String(e)}`);
      }
      if (job) {
        await execute(job);
        continue;
      }
      await sleep(config.queue.poll_ms, undefined, { signal: idle }).catch(() => {});
    }
  };

  const sweepLoop = async (): Promise<void> => {
    while (!idle.aborted) {
      try {
        const r = await sweepExpired(db);
        if (r.requeued > 0) hooks.log(`sweeper re-queued ${r.requeued} expired job(s)`);
        for (const id of r.parkedIds) {
          const job = await db.job.findUnique({
            where: { id },
            select: { videoId: true, lastError: true },
          });
          await hooks.onParked(id, job?.videoId ?? null, job?.lastError ?? 'lease expired');
        }
      } catch (e) {
        hooks.log(`sweep failed: ${String(e)}`);
      }
      await sleep(Math.max(1000, leaseMs / 2), undefined, { signal: idle }).catch(() => {});
    }
  };

  const loops: Promise<void>[] = [sweepLoop()];
  for (const lane of JOB_LANES) {
    for (let i = 0; i < config.queue.lanes[lane]; i++) loops.push(laneLoop(lane));
  }
  hooks.log(`runner ${owner} started (${loops.length - 1} lane slots; kinds: ${kinds.join(', ')})`);

  const done = Promise.all(loops).then(() => undefined);

  const stop = async (): Promise<void> => {
    if (stopping.signal.aborted) return done;
    stopping.abort();
    for (const c of running.values()) c.abort();
    await done;
    const released = await release(db, owner);
    hooks.log(`runner ${owner} stopped; released ${released} job(s)`);
  };

  const drain = async (): Promise<void> => {
    if (!draining.signal.aborted) {
      hooks.log(
        `runner ${owner} draining: finishing ${running.size} running job(s), claiming no more`,
      );
      draining.abort();
    }
    await done;
    hooks.log(`runner ${owner} drained`);
  };

  return { owner, stop, drain, done };
}
