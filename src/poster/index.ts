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

/** Summary of one poster pass. Zero-valued on every clean-skip path (§8). */
export interface PosterResult {
  runId: string;
  postedCount: number;
  /** Already-posted (idempotency) or not present in the current video queue. */
  skippedCount: number;
  failures: PostFailure[];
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
    processedAt: now.toISOString(),
  };
}

/**
 * Process the current run's approval. Returns a zero-result (never throws) on
 * every guard failure: no gate file, `autoPost` off, `runId` mismatch, or
 * expiry. Expired and successful passes archive the gate file; `autoPost`-off
 * and `runId`-mismatch leave it in place for a later run.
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

    try {
      const { tiktokVideoUrl } = await options.poster.post(item);
      markAsPosted(item.productId, tiktokVideoUrl);
      postedIds.add(approved.videoId);
      result.postedCount += 1;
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
    }
  }

  // Archive on success even with partial failures — re-firing needs fresh approval (§6 step 4).
  archiveApproval(approval, 'success');
  return result;
}
