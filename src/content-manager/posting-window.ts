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
 * exactly {@link WEEK_WINDOW_DAYS} after the *oldest* post currently inside the
 * trailing window — the first one to roll off. That is precisely the moment
 * {@link postsInTrailingWeek} drops below the cap.
 *
 * `postsThisWeek` is expected to be the already-windowed set (the output of
 * {@link postsInTrailingWeek}). Returns `null` for an empty set — no posts are
 * counting, so there is nothing to free.
 */
export function nextSlotFreesAt(postsThisWeek: PostedVideo[]): Date | null {
  if (postsThisWeek.length === 0) {
    return null;
  }
  const oldest = postsThisWeek.reduce((min, p) =>
    new Date(p.postedAt) < new Date(min.postedAt) ? p : min,
  );
  const frees = new Date(oldest.postedAt);
  frees.setDate(frees.getDate() + WEEK_WINDOW_DAYS);
  return frees;
}
