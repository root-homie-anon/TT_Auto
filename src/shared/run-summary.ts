/**
 * The decisions `scripts/run-pipeline.ts` makes in its `finally` block, between
 * "the run is over" and "print a summary and write last-run.json".
 *
 * They live here for the same reason `retry-runner.ts` does: `run-pipeline.ts`
 * calls `main()` at module scope, so importing it runs the pipeline. Nothing in
 * that file can be tested where it sits, and all 288 lines report 0% coverage.
 * What stays there is the part a test cannot observe — printing, the lock, the
 * calls into the stage modules, and the writes.
 */

import type { PipelineError, PipelineStage, QueuedProduct } from './types.js';

/**
 * Statuses that mean a product got at least as far as having assets. A product
 * sitting at `video_ready` collected its assets successfully, so the summary's
 * "assets collected" figure is cumulative, not a snapshot of who is parked at
 * `assets_ready` right now.
 */
const ASSETS_REACHED: readonly QueuedProduct['status'][] = [
  'assets_ready',
  'script_ready',
  'video_ready',
  'post_ready',
];

/** Same rule one stage later: a product at `post_ready` did get a script written. */
const SCRIPT_REACHED: readonly QueuedProduct['status'][] = [
  'script_ready',
  'video_ready',
  'post_ready',
];

/** The per-stage ok/failed counts the run summary prints. */
export interface QueueCounts {
  readonly assetsReady: number;
  readonly assetsFailed: number;
  readonly scriptsReady: number;
  readonly scriptsFailed: number;
  readonly videosFailed: number;
}

/** Roll the final queue up into the five figures the summary reports. */
export function countQueueStatuses(queue: readonly QueuedProduct[]): QueueCounts {
  return {
    assetsReady: queue.filter((p) => ASSETS_REACHED.includes(p.status)).length,
    assetsFailed: queue.filter((p) => p.status === 'assets_failed').length,
    scriptsReady: queue.filter((p) => SCRIPT_REACHED.includes(p.status)).length,
    scriptsFailed: queue.filter((p) => p.status === 'script_failed').length,
    videosFailed: queue.filter((p) => p.status === 'video_failed').length,
  };
}

/**
 * Whether a logged entry is a failure at all.
 *
 * `level` is optional on `PipelineError`, and the agents that report genuine
 * failures mostly omit it, so an absent level reads as an error. `'info'` does
 * not: the retry sweep logs a successful reset that way, and `lock.ts` logs a
 * reclaimed stale lock that way. Folding those into the run's error list made a
 * clean run that merely retried one product report errors and record itself as
 * `failed`.
 */
export function isFailureEntry(entry: PipelineError): boolean {
  return entry.level !== 'info';
}

/** Render a logged entry the way the run summary lists it. */
export function formatLoggedError(entry: PipelineError): string {
  const suffix = entry.productId ? ` (${entry.productId})` : '';
  return `[${entry.agent}] ${entry.message}${suffix}`;
}

export interface MergeRunErrorsInput {
  /** Messages the pipeline caught itself, in the order it caught them. */
  readonly caught: readonly string[];
  /** Everything in the error log, of any age and any level. */
  readonly logged: readonly PipelineError[];
  /** Epoch ms the run started; entries older than this belong to a previous run. */
  readonly startTime: number;
}

/**
 * The run's error list: what the pipeline caught, plus the failures agents
 * logged during this run.
 *
 * A caught error is usually also logged by the agent that raised it, so an
 * entry whose raw message already appears in `caught` is dropped rather than
 * listed twice.
 */
export function mergeRunErrors(input: MergeRunErrorsInput): string[] {
  const merged = [...input.caught];

  for (const entry of input.logged) {
    if (new Date(entry.timestamp).getTime() < input.startTime) continue;
    if (!isFailureEntry(entry)) continue;
    if (merged.includes(entry.message)) continue;
    merged.push(formatLoggedError(entry));
  }

  return merged;
}

/** The stage `last-run.json` records once the run is over. */
export function terminalStage(errors: readonly string[]): PipelineStage {
  return errors.length > 0 ? 'failed' : 'done';
}
