import type { VideoQueueItem } from '../shared/types.js';
import type { PlatformPoster } from './index.js';

/**
 * Thrown when the auto-post gate is enabled (`features.autoPost = true`) but no
 * real platform posting client has been wired yet. Surfaces per-video through
 * `postApprovedVideos` as a recorded `PostFailure` (it never crashes the run),
 * so flipping the flag without a client produces a loud, logged failure rather
 * than a silent no-post.
 */
export class PlatformPosterNotImplementedError extends Error {
  constructor(videoId: string) {
    super(
      `TikTok posting client not implemented — cannot auto-post ${videoId}. ` +
        'Posting is manual during the pilot; build a real PlatformPoster before ' +
        'enabling features.autoPost.',
    );
    this.name = 'PlatformPosterNotImplementedError';
  }
}

/**
 * The platform poster D2e wires into the pipeline's Step 7. There is no live
 * TikTok Content Posting integration yet (and the build plan explicitly defers
 * one — see `docs/architecture/auto-post-gate.md`), so this seam throws on use.
 *
 * The gate is doubly inert: `postApprovedVideos` bypasses the poster entirely
 * while `features.autoPost` is false, and even when the flag flips this seam
 * fails safe and visibly until a real client replaces it. Tests inject their
 * own `PlatformPoster`; this is the production default until then.
 */
export function createPlatformPoster(): PlatformPoster {
  return {
    post(video: VideoQueueItem): Promise<{ tiktokVideoUrl: string }> {
      throw new PlatformPosterNotImplementedError(video.productId);
    },
  };
}
