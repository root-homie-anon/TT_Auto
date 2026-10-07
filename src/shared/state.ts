import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'fs';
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
  return JSON.parse(raw) as T;
}

function writeJson<T>(filename: string, data: T): void {
  writeFileSync(statePath(filename), JSON.stringify(data, null, 2), 'utf-8');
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

export function appendError(error: PipelineError): void {
  const errors = readErrors();
  errors.push(error);
  writeJson('errors.json', errors);
}

const ERROR_RETENTION_DAYS = 7;

export function trimErrors(): void {
  const errors = readErrors();
  const cutoff = new Date();
  cutoff.setDate(cutoff.getDate() - ERROR_RETENTION_DAYS);
  const trimmed = errors.filter((e) => new Date(e.timestamp) > cutoff);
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
