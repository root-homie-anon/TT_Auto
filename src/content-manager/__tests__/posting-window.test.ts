import { describe, it, expect } from 'vitest';
import type { PostedVideo } from '../../shared/types.js';
import {
  WEEK_WINDOW_DAYS,
  postsInTrailingWeek,
  isAtWeeklyLimit,
  nextSlotFreesAt,
} from '../posting-window.js';

const NOW = new Date('2026-06-17T12:00:00.000Z');

function postedDaysAgo(days: number, id = `p${days}`): PostedVideo {
  const at = new Date(NOW);
  at.setDate(at.getDate() - days);
  return {
    productId: id,
    productName: `Product ${id}`,
    postedAt: at.toISOString(),
    tiktokVideoUrl: `https://tiktok.com/@h/${id}`,
    caption: 'caption',
    performance: {
      views: 0,
      likes: 0,
      comments: 0,
      shares: 0,
      clicks: 0,
      conversions: 0,
      commissionEarned: 0,
    },
  };
}

describe('postsInTrailingWeek', () => {
  it('returns nothing when no posts exist', () => {
    expect(postsInTrailingWeek([], NOW)).toEqual([]);
  });

  it('counts a post made one day ago', () => {
    expect(postsInTrailingWeek([postedDaysAgo(1)], NOW)).toHaveLength(1);
  });

  it('counts a post made six days ago (inside the window)', () => {
    expect(postsInTrailingWeek([postedDaysAgo(6)], NOW)).toHaveLength(1);
  });

  it('drops a post made exactly seven days ago (strict boundary)', () => {
    expect(postsInTrailingWeek([postedDaysAgo(WEEK_WINDOW_DAYS)], NOW)).toHaveLength(0);
  });

  it('drops a post made eight days ago', () => {
    expect(postsInTrailingWeek([postedDaysAgo(8)], NOW)).toHaveLength(0);
  });

  it('keeps only the in-window posts from a mixed set', () => {
    const result = postsInTrailingWeek(
      [postedDaysAgo(1, 'recent'), postedDaysAgo(10, 'old'), postedDaysAgo(3, 'mid')],
      NOW,
    );
    expect(result.map((p) => p.productId)).toEqual(['recent', 'mid']);
  });
});

describe('isAtWeeklyLimit', () => {
  it('is not at limit below the cap', () => {
    expect(isAtWeeklyLimit(4, 5)).toBe(false);
  });

  it('is at limit exactly at the cap (inclusive boundary)', () => {
    expect(isAtWeeklyLimit(5, 5)).toBe(true);
  });

  it('is at limit above the cap', () => {
    expect(isAtWeeklyLimit(6, 5)).toBe(true);
  });

  it('is not at limit with zero posts', () => {
    expect(isAtWeeklyLimit(0, 5)).toBe(false);
  });
});

describe('nextSlotFreesAt', () => {
  /** Seven days after the given post — the instant it leaves the trailing window. */
  function rollOffOf(post: PostedVideo): Date {
    const at = new Date(post.postedAt);
    at.setDate(at.getDate() + WEEK_WINDOW_DAYS);
    return at;
  }

  it('returns null when no posts are counting', () => {
    expect(nextSlotFreesAt([], 5)).toBeNull();
  });

  it('frees seven days after a single post', () => {
    const post = postedDaysAgo(2);
    expect(nextSlotFreesAt([post], 1)).toEqual(rollOffOf(post));
  });

  it('keys off the oldest post in the window, not the newest', () => {
    const oldest = postedDaysAgo(6, 'oldest');
    const frees = nextSlotFreesAt([postedDaysAgo(1, 'newest'), oldest, postedDaysAgo(3, 'mid')], 3);
    expect(frees).toEqual(rollOffOf(oldest));
  });

  it('frees within the next day when the oldest post is nearly seven days old', () => {
    // Oldest post is 6 days old at NOW, so its slot frees ~1 day out — never a full week.
    const frees = nextSlotFreesAt([postedDaysAgo(6)], 1);
    const oneDayOut = new Date(NOW);
    oneDayOut.setDate(oneDayOut.getDate() + 2);
    expect(frees!.getTime()).toBeLessThan(oneDayOut.getTime());
    expect(frees!.getTime()).toBeGreaterThan(NOW.getTime());
  });

  it('returns null when the count is already under the cap', () => {
    expect(nextSlotFreesAt([postedDaysAgo(1), postedDaysAgo(2)], 5)).toBeNull();
  });

  /**
   * The cap is enforced when a video is packaged, not when it is posted, so the
   * trailing-week count can exceed it. The oldest post rolling off then leaves
   * the count still at the cap — naming its roll-off would send the operator to
   * run the pipeline a day early, where packaging would silently refuse.
   */
  it('does not name the oldest post when the count is over the cap', () => {
    const oldest = postedDaysAgo(6, 'oldest');
    const secondOldest = postedDaysAgo(5, 'second');
    const frees = nextSlotFreesAt([oldest, secondOldest, postedDaysAgo(1, 'newest')], 2);
    expect(frees).not.toEqual(rollOffOf(oldest));
    expect(frees).toEqual(rollOffOf(secondOldest));
  });

  it('waits for every surplus post to roll off, not just the first', () => {
    // Four posts against a cap of 2: the count must fall to 1, so the three
    // oldest have to leave the window — the answer is the third-oldest.
    const thirdOldest = postedDaysAgo(4, 'third');
    const posts = [
      postedDaysAgo(6, 'oldest'),
      postedDaysAgo(5, 'second'),
      thirdOldest,
      postedDaysAgo(1, 'newest'),
    ];
    expect(nextSlotFreesAt(posts, 2)).toEqual(rollOffOf(thirdOldest));
  });

  it('is unaffected by the order the posts arrive in', () => {
    const secondOldest = postedDaysAgo(5, 'second');
    const posts = [postedDaysAgo(6, 'oldest'), secondOldest, postedDaysAgo(1, 'newest')];
    const shuffled = [posts[2]!, posts[0]!, posts[1]!];
    expect(nextSlotFreesAt(shuffled, 2)).toEqual(nextSlotFreesAt(posts, 2));
    expect(nextSlotFreesAt(shuffled, 2)).toEqual(rollOffOf(secondOldest));
  });

  it('does not mutate the array it is given', () => {
    const posts = [postedDaysAgo(1, 'newest'), postedDaysAgo(6, 'oldest')];
    nextSlotFreesAt(posts, 2);
    expect(posts.map((p) => p.productId)).toEqual(['newest', 'oldest']);
  });
});
