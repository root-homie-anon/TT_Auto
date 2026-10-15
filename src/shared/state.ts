import { readFileSync, writeFileSync, existsSync, mkdirSync, renameSync } from 'fs';
import { resolve } from 'path';
import { getProjectRoot } from './config.js';
import type {
  QueuedProduct,
  VideoQueueItem,
  PostedVideo,
  LastRun,
  PipelineError,
  ResearchLogEntry,
  AnalystSignals,
} from './types.js';
import {
  RETRYABLE_STATUSES,
  resolvePolicy,
  isStructuralFailure,
  wasRetriedInRun,
  type FailedStatus,
  type RetryConfigOverrides,
} from './retry-policy.js';

function statePath(filename: string): string {
  const dir = resolve(getProjectRoot(), 'state');
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true });
  }
  return resolve(dir, filename);
}

function readJson<T>(filename: string, fallback: T): T {
  const path = statePath(filename);
  if (!existsSync(path)) return fallback;
  const raw = readFileSync(path, 'utf-8');
  try {
    return JSON.parse(raw) as T;
  } catch (err) {
    // Deliberately NOT a silent fallback, even though `dashboard/src/lib/state-reader.ts`
    // does exactly that for the same filenames. That module is a read-only viewer, where
    // showing an empty panel beats crashing the page; this one is the authoritative store,
    // and answering `[]` for a corrupt `product-queue.json` would make the next write
    // persist that empty array over the operator's real queue. Losing the queue silently
    // is worse than refusing to run.
    //
    // What is fixed here is the diagnosis: `JSON.parse` alone throws
    // `Unexpected end of JSON input` naming nothing, so an operator got a stack trace
    // with no file in it for a condition whose only remedy is knowing which file to
    // inspect or delete.
    const cause = err instanceof Error ? err.message : String(err);
    throw new Error(`Corrupt state file ${filename} at ${path}: ${cause}`);
  }
}

function writeJson<T>(filename: string, data: T): void {
  // Write-then-rename rather than a bare `writeFileSync`, because `rename` is atomic
  // within a filesystem: a reader sees either the old file or the new one, never a
  // half-written one. The non-atomic version was the reachable cause of the corruption
  // the reader above now has to report -- every entry point writes through here, a run
  // killed mid-write (operator Ctrl-C, launchd timeout, OOM) truncated the file, and the
  // next run threw on startup.
  //
  // `dashboard/src/lib/approval.ts` already writes its gate file this way for this exact
  // reason; the asymmetry was that the dashboard was hardened against corruption the
  // core state layer could produce, while the core layer could still produce it.
  const dest = statePath(filename);
  const tmp = `${dest}.tmp`;
  writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf-8');
  renameSync(tmp, dest);
}

// Product queue
export function readProductQueue(): QueuedProduct[] {
  return readJson('product-queue.json', []);
}

export function writeProductQueue(products: QueuedProduct[]): void {
  writeJson('product-queue.json', products);
}

// Video queue
export function readVideoQueue(): VideoQueueItem[] {
  return readJson('video-queue.json', []);
}

export function writeVideoQueue(items: VideoQueueItem[]): void {
  writeJson('video-queue.json', items);
}

// Posted log
export function readPosted(): PostedVideo[] {
  return readJson('posted.json', []);
}

export function writePosted(posts: PostedVideo[]): void {
  writeJson('posted.json', posts);
}

// Research log
export function readResearchLog(): ResearchLogEntry[] {
  return readJson('research-log.json', []);
}

export function writeResearchLog(entries: ResearchLogEntry[]): void {
  writeJson('research-log.json', entries);
}

// Last run
export function readLastRun(): LastRun | null {
  return readJson<LastRun | null>('last-run.json', null);
}

export function writeLastRun(run: LastRun): void {
  writeJson('last-run.json', run);
}

// Errors
export function readErrors(): PipelineError[] {
  return readJson('errors.json', []);
}

const ERROR_RETENTION_DAYS = 7;

function retentionCutoff(): Date {
  const cutoff = new Date();
  cutoff.setDate(cutoff.getDate() - ERROR_RETENTION_DAYS);
  return cutoff;
}

/**
 * True when an entry is young enough to keep.
 *
 * An entry whose timestamp will not parse is **kept**, not dropped. The
 * obvious spelling of this filter — `new Date(e.timestamp) > cutoff` — reads
 * as "keep the recent ones" but silently discards those, because every
 * comparison against an invalid date is false. That makes the entries whose
 * timestamp is already suspect the first ones to disappear. This is a
 * diagnostic log, so the safe direction is to retain what we cannot date and
 * let an operator look at it. No in-tree writer can produce one (every call
 * site passes `new Date().toISOString()`), but `state/errors.json` is a plain
 * file an operator edits by hand, and `readJson` does not validate it.
 */
function isWithinRetention(error: PipelineError, cutoff: number): boolean {
  const at = new Date(error.timestamp).getTime();
  return Number.isNaN(at) || at > cutoff;
}

export function appendError(error: PipelineError): void {
  // Retention is enforced here, on the write path, and not only by the daily
  // sweep. `trimErrors()` has exactly one production caller — run-pipeline.ts
  // — while `appendError` is reached from the scriptwriter, the video
  // producer, the asset collector and the lock, every one of which
  // `run-retry.ts` and `run-video.ts` drive without ever trimming. The retry
  // sweep is the entry point that runs *because* things are failing, so it is
  // where the log grows fastest and was the one place the discipline never
  // reached. Filtering on append makes it structural: a new writer, or a new
  // entry script, cannot forget to call the sweep.
  //
  // Silent by design, unlike `trimErrors()` — this runs once per recorded
  // error, and an eviction notice per append would bury the errors themselves.
  const cutoff = retentionCutoff().getTime();
  const kept = readErrors().filter((e) => isWithinRetention(e, cutoff));
  kept.push(error);
  writeJson('errors.json', kept);
}

/**
 * Explicit retention sweep, run at the start of the daily pipeline.
 *
 * Still worth keeping now that `appendError` also enforces retention: a run
 * that records no errors never reaches the write path, so without this a log
 * left behind by a previous version — or by a since-removed writer — would sit
 * there indefinitely.
 */
export function trimErrors(): void {
  const errors = readErrors();
  const cutoff = retentionCutoff().getTime();
  const trimmed = errors.filter((e) => isWithinRetention(e, cutoff));
  if (trimmed.length < errors.length) {
    console.log(`[state] Trimmed ${errors.length - trimmed.length} errors older than ${ERROR_RETENTION_DAYS} days`);
    writeJson('errors.json', trimmed);
  }
}

// Product helpers
export function updateProduct(productId: string, update: Partial<QueuedProduct>): void {
  const queue = readProductQueue();
  const idx = queue.findIndex((p) => p.id === productId || p.tiktokShopId === productId);
  if (idx === -1) return;
  Object.assign(queue[idx]!, update);
  writeProductQueue(queue);
}

/**
 * Returns products eligible for automatic retry per the B0 retry-policy contract.
 *
 * A product is retryable if ALL of the following hold:
 * 1. Its status is one of `assets_failed`, `script_failed`, or `video_failed`.
 * 2. The count of FailRecord entries whose `status` matches the current failed status
 *    is strictly less than the per-stage `maxAttempts` cap (per-stage, not global).
 * 3. The cooldown has elapsed: `now - lastRetryAt >= cooldownMinutes` for the stage.
 *    Products with no `lastRetryAt` are always eligible (never retried before).
 * 4. The latest FailRecord does not contain a structural-failure substring for the stage
 *    (those go to dead_letter, not retried).
 * 5. (B4 consecutive-retry guard, only when `runStartTime` is passed) the product was
 *    not already retried within the current run's window — see {@link wasRetriedInRun}.
 *    This is independent of the cooldown, which a long run can outlive.
 *
 * Config overrides via `config.json` `retry` block take precedence over policy defaults.
 */
export function getRetryableProducts(
  now: Date,
  overrides?: RetryConfigOverrides,
  runStartTime?: Date,
): QueuedProduct[] {
  const queue = readProductQueue();
  const retryable: QueuedProduct[] = [];

  for (const product of queue) {
    if (!RETRYABLE_STATUSES.includes(product.status as FailedStatus)) continue;

    const failedStatus = product.status as FailedStatus;
    const policy = resolvePolicy(failedStatus, overrides);
    const history = product.failHistory ?? [];

    // Per-stage attempt count: only records matching the current failed status
    const stageAttempts = history.filter((r) => r.status === failedStatus).length;
    if (stageAttempts >= policy.maxAttempts) continue;

    // Structural-failure check against the latest FailRecord for this stage
    const latestForStage = [...history].reverse().find((r) => r.status === failedStatus);
    if (latestForStage && isStructuralFailure(failedStatus, latestForStage.error)) continue;

    // Cooldown check
    if (product.lastRetryAt) {
      const lastRetry = new Date(product.lastRetryAt).getTime();
      const cooldownMs = policy.cooldownMinutes * 60 * 1000;
      // Deliberately NOT failed closed on an unparseable stamp, unlike `wasRetriedInRun`
      // below. Refusing the product here would STRAND it: the stamp is only ever rewritten
      // by a retry, so a product the cooldown rejects on a corrupt stamp is never retried
      // and never dead-lettered either. Treating an unknown stamp as "no cooldown
      // information" keeps it eligible for the manual runner, which retries it once and
      // rewrites the stamp, self-healing the record — while the in-run sweep still guards
      // it out via `wasRetriedInRun`. The `isFinite` test changes nothing on its own (a
      // NaN comparison was already false); it is here so the case reads as a decision
      // rather than as an oversight, and it is pinned by its own tests.
      if (Number.isFinite(lastRetry) && now.getTime() - lastRetry < cooldownMs) continue;
    }

    // Consecutive-retry guard (B4): never retry a product twice within one run window
    if (runStartTime && wasRetriedInRun(product.lastRetryAt, runStartTime)) continue;

    retryable.push(product);
  }

  return retryable;
}

// Analyst signals
export function readAnalystSignals(): AnalystSignals | null {
  return readJson<AnalystSignals | null>('analyst-signals.json', null);
}

export function writeAnalystSignals(signals: AnalystSignals): void {
  writeJson('analyst-signals.json', signals);
}
