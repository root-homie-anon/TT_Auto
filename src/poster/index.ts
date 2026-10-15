import { loadConfig } from '../shared/config.js';
import { archiveApproval, isExpired, readApproval } from '../shared/approval.js';
import { appendError, readLastRun, readPosted, readVideoQueue } from '../shared/state.js';
import { markAsPosted } from '../content-manager/index.js';
import type { VideoQueueItem } from '../shared/types.js';

/**
 * Auto-post poster agent (D2b) — the consumer side of the gate designed in
 * `docs/architecture/auto-post-gate.md` §6. Reads the per-run approval written
 * by the dashboard/CLI (D2a), and for each approved video calls the platform
 * client, recording successes to `posted.json` and failures to `errors.json`
 * with sibling videos continuing. The gate file is archived afterwards so a run
 * never re-fires without a fresh approval.
 *
 * Two deviations from the §6 sketch, both forced by current reality, neither
 * changing the contract:
 *
 *  - **Injected platform client.** The design says "call the existing platform
 *    client the human handoff uses today", but today's handoff is fully manual
 *    — no posting client exists yet. Rather than author a speculative TikTok
 *    integration, the client is a {@link PlatformPoster} seam passed in by the
 *    caller (D2e wires the real one). Tests mock it. The gate ships behind
 *    `features.autoPost = false`, so nothing posts until that switch flips.
 *  - **`videoId` joins on `productId`.** A {@link VideoQueueItem} is identified
 *    by `productId` (its only stable id) and `markAsPosted` is keyed the same
 *    way, so the approval's `videoId` is matched against `productId` for the
 *    posted-log and queue-membership checks — the only coherent join given the
 *    queue/posted models.
 */

/** A video that the platform client refused; siblings still post (§6 step 3). */
export interface PostFailure {
  videoId: string;
  productSlug: string;
  error: string;
}

/**
 * A video the platform accepted but whose local record could not be written.
 * Counted in {@link PosterResult.postedCount} — it is live — and reported
 * separately from {@link PostFailure} because the two need opposite responses:
 * a refused post is safe to approve again, a live-but-unrecorded one is not.
 */
export interface UnrecordedPost {
  videoId: string;
  productSlug: string;
  tiktokVideoUrl: string;
  error: string;
}

/** Summary of one poster pass. Zero-valued on every clean-skip path (§8). */
export interface PosterResult {
  runId: string;
  postedCount: number;
  /** Already-posted (idempotency) or not present in the current video queue. */
  skippedCount: number;
  failures: PostFailure[];
  /** Live on the platform, missing from `posted.json`. Needs operator reconciliation. */
  unrecorded: UnrecordedPost[];
  processedAt: string;
}

/**
 * The platform-posting seam. The real implementation (a TikTok client) lands
 * with D2e; until then callers — chiefly tests — supply their own.
 */
export interface PlatformPoster {
  post(video: VideoQueueItem): Promise<{ tiktokVideoUrl: string }>;
}

export interface PostApprovedVideosOptions {
  /** Posts a single queued video to the platform. Injected; no default exists yet. */
  poster: PlatformPoster;
  /** Clock seam for expiry checks and timestamps. Defaults to now. */
  now?: Date;
}

function zeroResult(runId: string, now: Date): PosterResult {
  return {
    runId,
    postedCount: 0,
    skippedCount: 0,
    failures: [],
    unrecorded: [],
    processedAt: now.toISOString(),
  };
}

/**
 * Process the current run's approval. Returns a zero-result (never throws) on
 * every guard failure: no gate file, `autoPost` off, `runId` mismatch, or
 * expiry. Expired and successful passes archive the gate file; `autoPost`-off
 * and `runId`-mismatch leave it in place for a later run.
 *
 * Per video the platform call and the local record are reported separately:
 * a refused post lands in {@link PosterResult.failures}, a post the platform
 * accepted but that could not be recorded lands in
 * {@link PosterResult.unrecorded} and still counts toward `postedCount`.
 */
export async function postApprovedVideos(
  options: PostApprovedVideosOptions,
): Promise<PosterResult> {
  const now = options.now ?? new Date();
  const approval = readApproval();

  // No gate file → nothing to do, not an error (§8).
  if (!approval) {
    return zeroResult('', now);
  }

  // Master kill switch off → fully bypass; leave the file for when it flips.
  if (!loadConfig().features.autoPost) {
    console.log('[poster] autoPost disabled — skipping (approval left in place)');
    return zeroResult(approval.runId, now);
  }

  // Stale approval from a previous run → leave in place, next run may match.
  const currentRunId = readLastRun()?.runId;
  if (!currentRunId || approval.runId !== currentRunId) {
    console.log(
      `[poster] approval runId ${approval.runId} != current run ` +
        `${currentRunId ?? '(none)'} — skipping`,
    );
    return zeroResult(approval.runId, now);
  }

  // Past the operator window → archive to expired/ for diagnostics.
  if (isExpired(approval, now)) {
    console.log(`[poster] approval for run ${approval.runId} expired — archiving`);
    archiveApproval(approval, 'expired');
    return zeroResult(approval.runId, now);
  }

  const result = zeroResult(approval.runId, now);
  const queue = readVideoQueue();
  const postedIds = new Set(readPosted().map((p) => p.productId));

  for (const approved of approval.approvedVideos) {
    if (postedIds.has(approved.videoId)) {
      console.log(`[poster] ${approved.videoId} already posted — skipping`);
      result.skippedCount += 1;
      continue;
    }

    const item = queue.find((v) => v.productId === approved.videoId);
    if (!item) {
      console.warn(`[poster] ${approved.videoId} not in video queue — skipping`);
      result.skippedCount += 1;
      continue;
    }

    let tiktokVideoUrl: string;
    try {
      ({ tiktokVideoUrl } = await options.poster.post(item));
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      appendError({
        timestamp: now.toISOString(),
        agent: 'poster',
        level: 'error',
        message: `Failed to post ${approved.videoId}: ${error}`,
        productId: approved.videoId,
      });
      result.failures.push({
        videoId: approved.videoId,
        productSlug: approved.productSlug,
        error,
      });
      continue;
    }

    // The video is live from here on, so it counts as posted even if nothing
    // below succeeds. `markAsPosted` is a `writeFileSync` chain and can throw
    // (ENOSPC, EACCES, a state/ dir that went away); reporting that as a
    // PostFailure would invite the operator to approve the same video again,
    // and the posted.json entry that would have refused it is precisely what
    // failed to write — so the duplicate guard cannot catch it either.
    postedIds.add(approved.videoId);
    result.postedCount += 1;
    try {
      markAsPosted(item.productId, tiktokVideoUrl);
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      result.unrecorded.push({
        videoId: approved.videoId,
        productSlug: approved.productSlug,
        tiktokVideoUrl,
        error,
      });
      try {
        appendError({
          timestamp: now.toISOString(),
          agent: 'poster',
          level: 'error',
          message:
            `Posted ${approved.videoId} to ${tiktokVideoUrl} but could not record it: ` +
            `${error} — the video is LIVE and absent from posted.json; reconcile it ` +
            `before approving it again`,
          productId: approved.videoId,
        });
      } catch (logErr) {
        // appendError writes to the same state dir that just failed. Losing the
        // diagnostic must not also discard the result that names the live post.
        console.error(
          `[poster] ${approved.videoId} is LIVE at ${tiktokVideoUrl}, unrecorded, ` +
            `and the error log could not be written either: ${String(logErr)}`,
        );
      }
    }
  }

  // Archive on success even with partial failures — re-firing needs fresh approval (§6 step 4).
  archiveApproval(approval, 'success');
  return result;
}
