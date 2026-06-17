import type { VideoQueueItem } from '../shared/types.js';
import type { ApprovedVideo } from '../shared/approval.js';

/**
 * Pure selection logic for the operator approve CLI (D2d). Bridges the
 * `post_ready` video queue to the approval gate's `ApprovedVideo` records,
 * keeping the queue→approval mapping and id-validation testable without `fs`,
 * `process.argv`, or the clock — `scripts/approve.ts` is the thin shell around
 * this.
 *
 * `videoId` joins on {@link VideoQueueItem.productId} — the same key the poster
 * (D2b) uses to match an approval against the queue and the posted log. The
 * gate's `productSlug` and `title` are audit-only (the poster never joins on
 * them), so they are derived from `productName` here.
 */

/**
 * kebab-case slug from a product name. Audit field only — the poster never
 * joins on it — so the mapping just needs to be stable and human-readable.
 */
export function slugify(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/** Map a queue item to its gate record (`videoId` = `productId`). */
export function toApprovedVideo(item: VideoQueueItem): ApprovedVideo {
  return {
    videoId: item.productId,
    productSlug: slugify(item.productName),
    title: item.productName,
  };
}

export interface ApprovalSelection {
  /** Resolved gate records, in request order, duplicates removed. */
  approvedVideos: ApprovedVideo[];
  /** Requested ids with no matching `post_ready` queue item. */
  unknownIds: string[];
  /** Requested ids supplied more than once (deduped in `approvedVideos`). */
  duplicateIds: string[];
}

/**
 * Resolve the operator's requested `videoId`s against the current `post_ready`
 * queue. Output follows request order (not queue order); a repeated id is
 * deduped and reported in `duplicateIds`; an id absent from the queue is
 * reported in `unknownIds` so the caller can refuse to write a partial
 * approval rather than silently dropping it. Never throws.
 */
export function resolveApprovalSelection(
  requestedIds: string[],
  queue: VideoQueueItem[],
): ApprovalSelection {
  const byId = new Map(queue.map((v) => [v.productId, v]));
  const approvedVideos: ApprovedVideo[] = [];
  const unknownIds: string[] = [];
  const duplicateIds: string[] = [];
  const seen = new Set<string>();

  for (const id of requestedIds) {
    if (seen.has(id)) {
      duplicateIds.push(id);
      continue;
    }
    seen.add(id);

    const item = byId.get(id);
    if (!item) {
      unknownIds.push(id);
      continue;
    }
    approvedVideos.push(toApprovedVideo(item));
  }

  return { approvedVideos, unknownIds, duplicateIds };
}
