/**
 * The decisions `scripts/run-retry.ts` makes between "here is the eligible set"
 * and "call the stage function".
 *
 * They live here rather than in the script for the same reason `retry-args.ts`
 * exists: `run-retry.ts` calls `main()` at module scope, so importing it runs the
 * sweep. Nothing in that file can be tested, and it reported 0% coverage across
 * all 315 lines. What stays there is the part a test cannot observe — printing,
 * the lock, process exit, and the calls into the stage modules.
 */

import {
  MISSING_MANIFEST_FOR_SCRIPT,
  MISSING_MANIFEST_FOR_VIDEO,
  MISSING_SCRIPT_FOR_VIDEO,
  hasFfmpegHalt,
  type FailedStatus,
} from './retry-policy.js';
import type { QueuedProduct } from './types.js';

/** What a sweep will actually retry, and whether the video stage was dropped from it. */
export interface RetrySelection {
  /** The products to retry, in the eligible set's order. */
  readonly selected: QueuedProduct[];
  /**
   * True when the environmental ffmpeg halt removed every `video_failed` product
   * from this sweep. The caller is expected to say so — the halt is the reason
   * `selected` may be empty despite a non-empty eligible set.
   */
  readonly ffmpegHalted: boolean;
}

/**
 * Narrows the eligible set down to what this sweep will retry.
 *
 * Order is load-bearing and matches what the runner did inline: the operator's
 * `--status` and `--product` filters apply **first**, and the ffmpeg halt is then
 * asked about what survives them. A sweep already narrowed to `assets_failed`
 * therefore never halts, because no `video_failed` product is left to carry the
 * signature — which is right, since the halt exists to stop the video stage.
 */
export function selectRetryCandidates(input: {
  readonly eligible: readonly QueuedProduct[];
  readonly statusFilter?: string | null;
  readonly productFilter?: string | null;
}): RetrySelection {
  const { eligible, statusFilter, productFilter } = input;

  let selected = [...eligible];

  if (statusFilter) {
    selected = selected.filter((p) => p.status === statusFilter);
  }
  if (productFilter) {
    selected = selected.filter(
      (p) => p.tiktokShopId === productFilter || p.id === productFilter,
    );
  }

  // ffmpeg-missing is environmental (§6): every video retry would fail the same
  // way, so the whole video stage sits this run out rather than each product
  // spending an attempt on it.
  const ffmpegHalted = hasFfmpegHalt(selected);
  if (ffmpegHalted) {
    selected = selected.filter((p) => p.status !== 'video_failed');
  }

  return { selected, ffmpegHalted };
}

/** Whether a stage can start, or which input file is missing and what to record. */
export type RetryInputResolution =
  | { readonly kind: 'ready' }
  | {
      readonly kind: 'missing';
      /** The input the stage could not find — what the operator is told. */
      readonly missing: 'manifest' | 'script';
      /**
       * The error to record on the `FailRecord`. Always a structural signature for
       * `failedStatus`, so the product dead-letters on this attempt instead of
       * spending its budget re-reading a file that will never appear.
       */
      readonly failureError: string;
    };

/**
 * Decides whether a retry has the on-disk inputs its stage needs.
 *
 * `assets_failed` needs nothing — the asset collector is what produces the
 * manifest. `script_failed` needs the manifest. `video_failed` needs both, and
 * reports the manifest first when both are gone, because the script cannot be
 * regenerated without it.
 *
 * The strings come from `retry-policy.ts` rather than being re-typed here: each
 * is an entry in its own stage's `structural` list, and the two stages use
 * deliberately different wording for the same missing manifest.
 */
export function resolveRetryInputs(input: {
  readonly failedStatus: FailedStatus;
  readonly hasManifest: boolean;
  readonly hasScript: boolean;
}): RetryInputResolution {
  const { failedStatus, hasManifest, hasScript } = input;

  if (failedStatus === 'script_failed' && !hasManifest) {
    return { kind: 'missing', missing: 'manifest', failureError: MISSING_MANIFEST_FOR_SCRIPT };
  }

  if (failedStatus === 'video_failed') {
    if (!hasManifest) {
      return { kind: 'missing', missing: 'manifest', failureError: MISSING_MANIFEST_FOR_VIDEO };
    }
    if (!hasScript) {
      return { kind: 'missing', missing: 'script', failureError: MISSING_SCRIPT_FOR_VIDEO };
    }
  }

  return { kind: 'ready' };
}

/**
 * Whether the runner should record a `FailRecord` of its own for this attempt.
 *
 * The stage modules append their own record (carrying the real error) when they
 * fail, so the runner must only write one when they did not. Writing a second
 * record for one attempt spends two of the stage's attempts on it and
 * dead-letters the product a full attempt early.
 *
 * `historyBefore` is the length read before the stage ran; `historyNow` is the
 * length on disk after it. Equal means the stage recorded nothing.
 */
export function shouldRecordFailure(historyBefore: number, historyNow: number): boolean {
  return historyNow === historyBefore;
}
