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
  it('returns null when no posts are counting', () => {
    expect(nextSlotFreesAt([])).toBeNull();
  });

  it('frees seven days after a single post', () => {
    const post = postedDaysAgo(2);
    const expected = new Date(post.postedAt);
    expected.setDate(expected.getDate() + WEEK_WINDOW_DAYS);
    expect(nextSlotFreesAt([post])).toEqual(expected);
  });

  it('keys off the oldest post in the window, not the newest', () => {
    const oldest = postedDaysAgo(6, 'oldest');
    const expected = new Date(oldest.postedAt);
    expected.setDate(expected.getDate() + WEEK_WINDOW_DAYS);
    const frees = nextSlotFreesAt([postedDaysAgo(1, 'newest'), oldest, postedDaysAgo(3, 'mid')]);
    expect(frees).toEqual(expected);
  });

  it('frees within the next day when the oldest post is nearly seven days old', () => {
    // Oldest post is 6 days old at NOW, so its slot frees ~1 day out — never a full week.
    const frees = nextSlotFreesAt([postedDaysAgo(6)]);
    const oneDayOut = new Date(NOW);
    oneDayOut.setDate(oneDayOut.getDate() + 2);
    expect(frees!.getTime()).toBeLessThan(oneDayOut.getTime());
    expect(frees!.getTime()).toBeGreaterThan(NOW.getTime());
  });
});
