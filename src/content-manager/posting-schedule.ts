/**
 * Pure next-posting-time scheduler.
 *
 * Extracted verbatim from content-manager's `getNextPostingTime` so the slot-selection
 * rules are pinned independently of config, runtime state, and the wall clock (same
 * convention as `posting-window.ts`, `output-retention.ts`, and `analyst/metrics.ts`).
 */

/** Slot-selection inputs, mirrored from `config.posting`. */
export interface PostingScheduleConfig {
  /** Minimum hours that must elapse after the last post before the next one. */
  minHoursBetweenPosts: number;
  /** Preferred posting times as `"HH:MM"`, interpreted in the host's local timezone. */
  optimalTimes: string[];
}

/** How many days ahead the scanner looks for an optimal slot before falling back. */
const SCHEDULE_LOOKAHEAD_DAYS = 2;

/** Used only when `optimalTimes` is empty so the fallback still produces a time. */
const DEFAULT_OPTIMAL_TIME = '07:00';

/**
 * Returns the ISO timestamp of the next posting slot.
 *
 * Rules — faithful 1:1 to the original inline logic:
 * - The earliest allowed instant is `max(now, lastPostAt + minHoursBetweenPosts)`.
 * - Scans `dayOffset` 0..{@link SCHEDULE_LOOKAHEAD_DAYS} × `optimalTimes` **in list order**,
 *   returning the first candidate **strictly after** that earliest instant. `optimalTimes`
 *   is assumed chronological within a day; an unsorted list yields the first list-order
 *   match, not the chronologically-earliest slot.
 * - `optimalTimes` are applied with `setHours`/`setDate`, so they resolve in the host's
 *   local timezone — matching production behaviour.
 * - Fallback when no slot in the look-ahead window qualifies: the next day at
 *   `optimalTimes[0]` (or {@link DEFAULT_OPTIMAL_TIME} if the list is empty).
 *
 * @param lastPostAt Most recent post time, or `null` when nothing has been posted yet
 *                   (treated as the epoch, so `now` governs the earliest instant).
 * @param now        Current time.
 * @param config     Min-gap + optimal times.
 */
export function computeNextPostingTime(
  lastPostAt: Date | null,
  now: Date,
  config: PostingScheduleConfig,
): string {
  const lastPost = lastPostAt ?? new Date(0);
  const minGap = config.minHoursBetweenPosts * 60 * 60 * 1000;
  const earliestNext = new Date(lastPost.getTime() + minGap);
  const effectiveStart = earliestNext > now ? earliestNext : now;

  for (let dayOffset = 0; dayOffset <= SCHEDULE_LOOKAHEAD_DAYS; dayOffset++) {
    for (const timeStr of config.optimalTimes) {
      const [hours, minutes] = timeStr.split(':').map(Number);
      const candidate = new Date(effectiveStart);
      candidate.setDate(candidate.getDate() + dayOffset);
      candidate.setHours(hours!, minutes!, 0, 0);

      if (candidate > effectiveStart) {
        return candidate.toISOString();
      }
    }
  }

  // Fallback: tomorrow at the first optimal time.
  const fallback = new Date(effectiveStart);
  fallback.setDate(fallback.getDate() + 1);
  const [h, m] = (config.optimalTimes[0] ?? DEFAULT_OPTIMAL_TIME).split(':').map(Number);
  fallback.setHours(h!, m!, 0, 0);
  return fallback.toISOString();
}
