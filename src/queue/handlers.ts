import { setTimeout as sleep } from 'node:timers/promises';
import type { Config } from '../config/load.js';
import type { Db } from '../db/db.js';
import type { ClaimedJob, JobKind } from '../shared/types.js';

export interface JobContext {
  db: Db;
  config: Config;
  /** Aborted on shutdown or when the lease is lost; long work must honour it. */
  signal: AbortSignal;
  /** Report progress (0..1, or null when unknown). Cheap: writes are throttled. */
  progress: (fraction: number | null, text?: string) => void;
}

export type JobHandler = (job: ClaimedJob, ctx: JobContext) => Promise<void>;
export type HandlerMap = Partial<Record<JobKind, JobHandler>>;

/** Kinds used by the queue tests. */
export const testHandlers: HandlerMap = {
  'test.noop': async () => {},
  'test.sleep': async (job, ctx) => {
    const ms = typeof job.payload['ms'] === 'number' ? job.payload['ms'] : 1000;
    await sleep(ms, undefined, { signal: ctx.signal });
  },
  'test.fail': async () => {
    throw new Error('test.fail always fails');
  },
};
