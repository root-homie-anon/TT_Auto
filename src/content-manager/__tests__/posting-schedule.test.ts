import { describe, it, expect } from 'vitest';
import { computeNextPostingTime } from '../posting-schedule.js';

/**
 * Builds a local-timezone Date so assertions stay timezone-independent: both the
 * function under test (which uses setHours/setDate) and the expected value resolve
 * optimal times in the same host-local zone, so the ISO strings match on any CI host.
 *
 * Base day is 2026-06-25 (mid-month, avoiding month-rollover edge cases).
 */
function local(hours: number, minutes: number, dayOffset = 0): Date {
  return new Date(2026, 5, 25 + dayOffset, hours, minutes, 0, 0);
}

const THREE_SLOTS = ['07:00', '12:00', '18:00'];

describe('computeNextPostingTime', () => {
  it('returns today’s first optimal time when now precedes all slots', () => {
    const result = computeNextPostingTime(null, local(6, 0), {
      minHoursBetweenPosts: 0,
      optimalTimes: THREE_SLOTS,
    });
    expect(result).toBe(local(7, 0).toISOString());
  });

  it('returns the next slot today when now falls between slots', () => {
    const result = computeNextPostingTime(null, local(8, 0), {
      minHoursBetweenPosts: 0,
      optimalTimes: THREE_SLOTS,
    });
    expect(result).toBe(local(12, 0).toISOString());
  });

  it('rolls to tomorrow’s first slot when now is past every slot today', () => {
    const result = computeNextPostingTime(null, local(20, 0), {
      minHoursBetweenPosts: 0,
      optimalTimes: THREE_SLOTS,
    });
    expect(result).toBe(local(7, 0, 1).toISOString());
  });

  it('measures the earliest instant from lastPost + minHoursBetweenPosts, not now', () => {
    // last post 10:00 + 4h gap = 14:00 earliest; now (09:00) is earlier and ignored.
    const result = computeNextPostingTime(local(10, 0), local(9, 0), {
      minHoursBetweenPosts: 4,
      optimalTimes: THREE_SLOTS,
    });
    expect(result).toBe(local(18, 0).toISOString());
  });

  it('skips a slot that equals the earliest instant (strict boundary)', () => {
    // effectiveStart is exactly 12:00; the 12:00 slot must be skipped, not returned.
    const result = computeNextPostingTime(null, local(12, 0), {
      minHoursBetweenPosts: 0,
      optimalTimes: THREE_SLOTS,
    });
    expect(result).toBe(local(18, 0).toISOString());
  });

  it('returns the first list-order match, not the chronologically-earliest, for unsorted times', () => {
    // start 07:00; list order puts 12:00 before 08:00, so 12:00 wins despite 08:00 being sooner.
    const result = computeNextPostingTime(null, local(7, 0), {
      minHoursBetweenPosts: 0,
      optimalTimes: ['12:00', '08:00'],
    });
    expect(result).toBe(local(12, 0).toISOString());
  });

  it('falls back to tomorrow at 07:00 when optimalTimes is empty', () => {
    const result = computeNextPostingTime(null, local(10, 0), {
      minHoursBetweenPosts: 0,
      optimalTimes: [],
    });
    expect(result).toBe(local(7, 0, 1).toISOString());
  });

  it('honours a multi-day gap from a recent post', () => {
    // last post 06-25 10:00 + 48h = 06-27 10:00 earliest; first slot after is 06-27 12:00.
    const result = computeNextPostingTime(local(10, 0), local(9, 0), {
      minHoursBetweenPosts: 48,
      optimalTimes: THREE_SLOTS,
    });
    expect(result).toBe(local(12, 0, 2).toISOString());
  });

  it('rolls a single-slot schedule to tomorrow when today’s slot has passed', () => {
    const result = computeNextPostingTime(null, local(9, 0), {
      minHoursBetweenPosts: 0,
      optimalTimes: ['07:00'],
    });
    expect(result).toBe(local(7, 0, 1).toISOString());
  });

  it('honours the minute component of an optimal time', () => {
    const result = computeNextPostingTime(null, local(7, 0), {
      minHoursBetweenPosts: 0,
      optimalTimes: ['07:30'],
    });
    expect(result).toBe(local(7, 30).toISOString());
  });

  it('returns a parseable ISO-8601 timestamp', () => {
    const result = computeNextPostingTime(null, local(8, 0), {
      minHoursBetweenPosts: 0,
      optimalTimes: THREE_SLOTS,
    });
    expect(Number.isNaN(Date.parse(result))).toBe(false);
  });
});
