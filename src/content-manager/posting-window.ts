import type { PostedVideo } from '../shared/types.js';

/**
 * Pure weekly-posting-limit window logic, extracted from `content-manager`
 * so the pilot cap (`channel.maxVideosPerWeek`) can be unit-tested without
 * touching `state/` JSON.
 *
 * **Semantics (resolves OQ3 / TD4):** the limit is enforced over a *rolling
 * trailing 7-day window* — a video counts against the cap until exactly 7×24h
 * after it was posted, then drops off. This is NOT a calendar week (Sun→Sat):
 * a post made last Tuesday still counts this Tuesday. The "Next slot frees"
 * line in `getDailyBriefing` is computed by {@link nextSlotFreesAt} against the
 * same rolling window, so display and enforcement now agree at the boundary.
 */

export const WEEK_WINDOW_DAYS = 7;

/**
 * Posts whose `postedAt` falls within the trailing {@link WEEK_WINDOW_DAYS}
 * days before `now`. The boundary is strict (`>`): a post made exactly 7 days
 * ago has rolled off and no longer counts.
 */
export function postsInTrailingWeek(posted: PostedVideo[], now: Date): PostedVideo[] {
  const windowStart = new Date(now);
  windowStart.setDate(windowStart.getDate() - WEEK_WINDOW_DAYS);
  return posted.filter((p) => new Date(p.postedAt) > windowStart);
}

/**
 * True once the trailing-week post count has reached the weekly cap. Boundary
 * is inclusive (`>=`): at exactly `maxPerWeek` posts, the limit is reached and
 * no further posts may be packaged.
 */
export function isAtWeeklyLimit(postsThisWeek: number, maxPerWeek: number): boolean {
  return postsThisWeek >= maxPerWeek;
}

/**
 * The instant the weekly cap next frees a slot under rolling-window enforcement:
 * {@link WEEK_WINDOW_DAYS} after the post whose roll-off takes the trailing-week
 * count *below* `maxPerWeek`. That is the moment {@link isAtWeeklyLimit} stops
 * answering true, which is what "next slot frees" means to an operator.
 *
 * It is keyed off the oldest post only when the count is exactly at the cap.
 * The count can exceed the cap — the cap is enforced when a video is *packaged*
 * (`buildPostingPackage`), not when it is posted, so a queue that accumulated
 * across weeks can be posted in one batch. With a surplus of `n`, the oldest
 * `n + 1` posts must roll off before a slot exists, so the answer is keyed off
 * the `n`-th oldest (0-indexed) rather than the first.
 *
 * `postsThisWeek` is expected to be the already-windowed set (the output of
 * {@link postsInTrailingWeek}). Returns `null` when no posts are counting, and
 * when the count is already under the cap — in both cases a slot is free now
 * and there is nothing to wait for.
 */
export function nextSlotFreesAt(postsThisWeek: PostedVideo[], maxPerWeek: number): Date | null {
  const surplus = postsThisWeek.length - maxPerWeek;
  if (postsThisWeek.length === 0 || surplus < 0) {
    return null;
  }
  const ascending = [...postsThisWeek].sort(
    (a, b) => new Date(a.postedAt).getTime() - new Date(b.postedAt).getTime(),
  );
  const lastToRollOff = ascending[surplus]!;
  const frees = new Date(lastToRollOff.postedAt);
  frees.setDate(frees.getDate() + WEEK_WINDOW_DAYS);
  return frees;
}
