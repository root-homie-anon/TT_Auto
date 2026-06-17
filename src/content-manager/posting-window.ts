import type { PostedVideo } from '../shared/types.js';

/**
 * Pure weekly-posting-limit window logic, extracted from `content-manager`
 * so the pilot cap (`channel.maxVideosPerWeek`) can be unit-tested without
 * touching `state/` JSON.
 *
 * **Semantics (resolves OQ3 / TD4):** the limit is enforced over a *rolling
 * trailing 7-day window* — a video counts against the cap until exactly 7×24h
 * after it was posted, then drops off. This is NOT a calendar week (Sun→Sat):
 * a post made last Tuesday still counts this Tuesday. The "Limit resets" line
 * in `getDailyBriefing` is computed against the next Sunday and is cosmetic
 * copy only — it does not drive enforcement, and the two can disagree near a
 * week boundary. Enforcement is the rolling window defined here.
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
