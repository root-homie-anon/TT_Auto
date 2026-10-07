/**
 * Per-stage retry policy constants — source of truth is the decision table in
 * docs/architecture/retry-policy.md §2, structural-failure patterns in §6.
 *
 * Config overrides: config.json `retry.maxAttempts.{assets,script,video}` and
 * `retry.cooldownMinutes.{assets,script,video}` take precedence over these
 * defaults when present.
 */

import type { FailRecord, ProductStatus, QueuedProduct } from './types.js';

export interface StagePolicy {
  /** The status the product is reset to when retried. */
  retryableTo: ProductStatus;
  /** Maximum number of FailRecord entries with the current failed status before dead_letter. */
  maxAttempts: number;
  /** Minimum wall-clock minutes between retries (per-product). */
  cooldownMinutes: number;
  /**
   * Substrings that, when present in the latest FailRecord.error, mark the failure
   * as structurally non-retryable — send straight to dead_letter, no attempt consumed.
   * Special sentinel: 'ffmpeg not installed or not in PATH' triggers a stage-wide
   * halt (logged + sweep exits early) rather than a per-product dead_letter.
   */
  structural: string[];
}

/** The failed status that triggers a stage-wide halt instead of per-product dead_letter. */
export const FFMPEG_HALT_SUBSTRING = 'ffmpeg not installed or not in PATH';

/**
 * Structural signatures the retry runner writes itself when a stage cannot start
 * because its input file is absent from disk.
 *
 * These are named rather than inlined for the same reason as
 * {@link FFMPEG_HALT_SUBSTRING}: the runner has to produce the exact string the
 * stage's `structural` list matches on, and a hand-typed copy that drifts would
 * silently downgrade an unretryable product from "dead-letter now" to "burn the
 * whole attempt budget re-reading a file that will never appear, then die with
 * `max_attempts_exceeded`" — a false account of why it died.
 *
 * The script and video stages deliberately use **different** strings for the same
 * missing manifest: each belongs to its own stage's `structural` list, so they are
 * per-stage signatures rather than an inconsistency to unify.
 */
export const MISSING_MANIFEST_FOR_SCRIPT = 'Asset manifest not found';
export const MISSING_MANIFEST_FOR_VIDEO = 'Missing manifest file on disk';
export const MISSING_SCRIPT_FOR_VIDEO = 'Missing script file on disk';

/**
 * Default per-stage policy values from the decision table in §2 / §6.
 * These are overridden by config.json `retry` block at runtime via `resolvePolicy`.
 */
export const DEFAULT_STAGE_POLICIES: Readonly<Record<'assets_failed' | 'script_failed' | 'video_failed', StagePolicy>> = {
  assets_failed: {
    retryableTo: 'queued',
    maxAttempts: 3,
    cooldownMinutes: 30,
    structural: ['Insufficient images'],
  },
  script_failed: {
    retryableTo: 'assets_ready',
    maxAttempts: 3,
    cooldownMinutes: 5,
    structural: [MISSING_MANIFEST_FOR_SCRIPT, 'Asset validation failed'],
  },
  video_failed: {
    retryableTo: 'script_ready',
    maxAttempts: 2,
    cooldownMinutes: 60,
    structural: [
      FFMPEG_HALT_SUBSTRING,
      MISSING_MANIFEST_FOR_VIDEO,
      MISSING_SCRIPT_FOR_VIDEO,
      'Input validation failed',
    ],
  },
} as const;

export type FailedStatus = keyof typeof DEFAULT_STAGE_POLICIES;
export const RETRYABLE_STATUSES = Object.keys(DEFAULT_STAGE_POLICIES) as FailedStatus[];

export interface RetryConfigOverrides {
  maxAttempts?: {
    assets?: number;
    script?: number;
    video?: number;
  };
  cooldownMinutes?: {
    assets?: number;
    script?: number;
    video?: number;
  };
}

/** The stage name a failed status belongs to — the key used by config overrides and §5's escalation error string. */
export function retryStage(status: FailedStatus): 'assets' | 'script' | 'video' {
  return status === 'assets_failed' ? 'assets' : status === 'script_failed' ? 'script' : 'video';
}

/** Narrows an arbitrary {@link ProductStatus} to one of the three the retry runner acts on. */
export function isRetryableStatus(status: ProductStatus): status is FailedStatus {
  return RETRYABLE_STATUSES.includes(status as FailedStatus);
}

/** A rejected config value and why, so a caller can say so rather than silently ignoring it. */
export interface RetryOverrideWarning {
  key: string;
  value: unknown;
  reason: string;
}

/** Sanitized overrides plus whatever was thrown away getting there. */
export interface RetryOverridesFromConfig {
  overrides: RetryConfigOverrides | undefined;
  warnings: RetryOverrideWarning[];
}

const STAGE_KEYS = ['assets', 'script', 'video'] as const;

/**
 * Reads `config.json`'s `retry` block into overrides, dropping any value that cannot mean
 * what it says.
 *
 * `loadConfig()` is a `JSON.parse` and a cast — it validates nothing — so every value here
 * arrives unchecked. Passing one straight through is how `--max-attempts abc` used to disable
 * the cap entirely: no comparison against `NaN` is ever true, so the limit silently stopped
 * existing. A cap is the wrong thing to lose quietly, so a malformed value falls back to the
 * default from the decision table.
 *
 * **Dropped, not fatal, but never silent.** A bad tuning number should not stop a pipeline the
 * way a missing font file does — the defaults are a working policy. But an operator who edited
 * `config.json` believes they changed something, so every rejection comes back as a warning for
 * the caller to surface. Returning them rather than logging keeps this pure.
 */
export function retryOverridesFromConfig(retry: unknown): RetryOverridesFromConfig {
  const warnings: RetryOverrideWarning[] = [];
  if (retry === undefined || retry === null) return { overrides: undefined, warnings };
  if (typeof retry !== 'object') {
    warnings.push({ key: 'retry', value: retry, reason: 'not an object' });
    return { overrides: undefined, warnings };
  }

  const block = retry as Record<string, unknown>;
  const maxAttempts = readStageNumbers(block.maxAttempts, 'retry.maxAttempts', isPositiveInteger, 'not a positive integer', warnings);
  const cooldownMinutes = readStageNumbers(block.cooldownMinutes, 'retry.cooldownMinutes', isNonNegativeNumber, 'not a number >= 0', warnings);

  const overrides: RetryConfigOverrides = {};
  if (maxAttempts) overrides.maxAttempts = maxAttempts;
  if (cooldownMinutes) overrides.cooldownMinutes = cooldownMinutes;

  return {
    overrides: Object.keys(overrides).length > 0 ? overrides : undefined,
    warnings,
  };
}

function readStageNumbers(
  raw: unknown,
  path: string,
  isValid: (value: unknown) => boolean,
  reason: string,
  warnings: RetryOverrideWarning[],
): Record<'assets' | 'script' | 'video', number> | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== 'object') {
    warnings.push({ key: path, value: raw, reason: 'not an object' });
    return undefined;
  }

  const source = raw as Record<string, unknown>;
  const result: Partial<Record<'assets' | 'script' | 'video', number>> = {};
  for (const stage of STAGE_KEYS) {
    const value = source[stage];
    if (value === undefined) continue;
    if (!isValid(value)) {
      warnings.push({ key: `${path}.${stage}`, value, reason });
      continue;
    }
    result[stage] = value as number;
  }
  return Object.keys(result).length > 0
    ? (result as Record<'assets' | 'script' | 'video', number>)
    : undefined;
}

function isPositiveInteger(value: unknown): boolean {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1;
}

function isNonNegativeNumber(value: unknown): boolean {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

/**
 * Layers [higher] on top of [lower], per stage and per field.
 *
 * The merge is per *value*, not per object: a CLI flag that sets only `maxAttempts` must not
 * discard a cooldown the operator configured, and a config block that sets only the video
 * stage must not erase a flag covering all three. Replacing wholesale is what the runner did
 * before the config block was read at all, and it was only correct because there was nothing
 * underneath to lose.
 */
export function mergeRetryOverrides(
  lower: RetryConfigOverrides | undefined,
  higher: RetryConfigOverrides | undefined,
): RetryConfigOverrides | undefined {
  if (!lower) return higher;
  if (!higher) return lower;

  const merged: RetryConfigOverrides = {};
  const maxAttempts = { ...lower.maxAttempts, ...higher.maxAttempts };
  const cooldownMinutes = { ...lower.cooldownMinutes, ...higher.cooldownMinutes };
  if (Object.keys(maxAttempts).length > 0) merged.maxAttempts = maxAttempts;
  if (Object.keys(cooldownMinutes).length > 0) merged.cooldownMinutes = cooldownMinutes;

  return Object.keys(merged).length > 0 ? merged : undefined;
}

/**
 * Returns the resolved policy for the given failed status, merging config overrides
 * on top of the defaults from the decision table.
 */
export function resolvePolicy(
  status: FailedStatus,
  overrides?: RetryConfigOverrides,
): StagePolicy {
  const base = DEFAULT_STAGE_POLICIES[status];
  if (!overrides) return base;

  const stageKey = retryStage(status);
  const maxAttempts = overrides.maxAttempts?.[stageKey] ?? base.maxAttempts;
  const cooldownMinutes = overrides.cooldownMinutes?.[stageKey] ?? base.cooldownMinutes;

  return { ...base, maxAttempts, cooldownMinutes };
}

/**
 * Returns true if the given error string contains a structural-failure substring
 * for the given stage, meaning the product should go straight to dead_letter.
 */
export function isStructuralFailure(status: FailedStatus, errorString: string): boolean {
  return DEFAULT_STAGE_POLICIES[status].structural.some((sig) => errorString.includes(sig));
}

/**
 * Consecutive-retry guard (B4): returns true if the product was already retried
 * within the current run's window — i.e. `lastRetryAt` is at or after `runStartTime`.
 *
 * This is distinct from the per-stage cooldown. A long-running pipeline can outlive
 * a short cooldown (script stage is only 5 min), so the cooldown alone would let a
 * product the run already retried become eligible again before the run finishes.
 * This guard pins the invariant "one retry per product per run" regardless of how
 * much wall-clock has passed since the retry.
 *
 * Boundary is inclusive: a retry stamped exactly at `runStartTime` belongs to this run.
 * A product never retried (`lastRetryAt` absent) is never guarded out.
 */
export function wasRetriedInRun(lastRetryAt: string | undefined, runStartTime: Date): boolean {
  if (!lastRetryAt) return false;
  const retriedAt = new Date(lastRetryAt).getTime();
  // An unparseable stamp means the last retry time is UNKNOWN, and a guard that
  // cannot verify must not authorize. Every comparison against NaN is false, so the
  // bare `>=` reported "not retried during this run" for a corrupt stamp and silently
  // repealed the one-retry-per-run invariant this function exists to hold.
  // `lastRetryAt` is read straight off product-queue.json by `readJson` with no
  // validation, so an older file format or a hand-edit reaches here.
  if (!Number.isFinite(retriedAt)) return true;
  return retriedAt >= runStartTime.getTime();
}

/**
 * True when any product in `products` carries the ffmpeg-missing signature on the
 * latest `FailRecord` for its current `video_failed` status.
 *
 * §6 treats ffmpeg-missing as *environmental*: it is a stage-wide halt, not a
 * per-product dead_letter, because every video retry in the batch will fail the
 * same way and consuming an attempt for each one burns the budget on a fault the
 * queue cannot fix. Both retry runners (the in-run sweep in `run-pipeline.ts` and
 * the manual `run-retry.ts`) ask this before touching any `video_failed` product.
 */
export function hasFfmpegHalt(
  products: readonly Pick<QueuedProduct, 'status' | 'failHistory'>[],
): boolean {
  return products.some((product) => {
    if (product.status !== 'video_failed') return false;
    const latest = [...(product.failHistory ?? [])]
      .reverse()
      .find((record) => record.status === 'video_failed');
    return latest?.error.includes(FFMPEG_HALT_SUBSTRING) ?? false;
  });
}

/** What the retry runner must persist for a product whose retry attempt just failed. */
export interface FailureOutcome {
  /** The status to write — the unchanged failed status, or `dead_letter` on escalation. */
  status: ProductStatus;
  /** The §5 escalation record to append, or `null` when the product stays retryable. */
  escalation: FailRecord | null;
}

/**
 * Decides what a *failed* retry attempt costs the product: stay at the failed
 * status for another attempt, or escalate to `dead_letter` per §5.
 *
 * `failHistory` is the history **as it stands after the failed attempt was
 * recorded**, and `error` is that attempt's error string. The stage modules
 * append their own `FailRecord` when they fail, so the runner passes what is on
 * disk rather than a count it kept itself — counting an attempt twice would
 * dead-letter a product a full attempt early.
 *
 * Three rules, checked in this order:
 *
 * 1. **ffmpeg-missing never dead-letters.** It sits in `video_failed`'s
 *    structural list so {@link isStructuralFailure} keeps such a product out of
 *    the eligible set, but §6 classes it as environmental — the product itself is
 *    fine and must survive to be retried once ffmpeg is installed. See
 *    {@link hasFfmpegHalt}.
 * 2. **Any other structural failure escalates immediately**, without waiting out
 *    the attempt budget: retrying cannot succeed, and leaving it at `*_failed`
 *    strands it outside both the eligible set and the dead-letter view. No
 *    escalation record is written, because `max_attempts_exceeded` would be a
 *    false account of why it died — the structural record already says why.
 * 3. **Otherwise the per-stage cap decides** (§4), counting only the records
 *    whose status matches the current failed status.
 *
 * `attempt` is the global `retryCount`-derived attempt number stamped on the
 * escalation record; it is deliberately not what the cap is compared against.
 */
export function planFailureOutcome(input: {
  failedStatus: FailedStatus;
  failHistory: FailRecord[] | undefined;
  error: string;
  attempt: number;
  timestamp: string;
  overrides?: RetryConfigOverrides;
}): FailureOutcome {
  const { failedStatus, failHistory, error, attempt, timestamp, overrides } = input;

  if (error.includes(FFMPEG_HALT_SUBSTRING)) {
    return { status: failedStatus, escalation: null };
  }

  if (isStructuralFailure(failedStatus, error)) {
    return { status: 'dead_letter', escalation: null };
  }

  const stageAttempts = (failHistory ?? []).filter(
    (record) => record.status === failedStatus,
  ).length;
  if (stageAttempts < resolvePolicy(failedStatus, overrides).maxAttempts) {
    return { status: failedStatus, escalation: null };
  }

  return {
    status: 'dead_letter',
    escalation: {
      status: 'dead_letter',
      error: `max_attempts_exceeded:${retryStage(failedStatus)}`,
      timestamp,
      attempt,
    },
  };
}
