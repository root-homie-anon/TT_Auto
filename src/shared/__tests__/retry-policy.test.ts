import { describe, it, expect } from 'vitest';

import { wasRetriedInRun } from '../retry-policy.js';

describe('wasRetriedInRun (B4 consecutive-retry guard)', () => {
  const RUN_START = new Date('2026-06-17T15:00:00.000Z');

  it('returns false when lastRetryAt is undefined (never retried)', () => {
    expect(wasRetriedInRun(undefined, RUN_START)).toBe(false);
  });

  it('returns false when lastRetryAt is before the run start window', () => {
    const before = new Date(RUN_START.getTime() - 1000).toISOString();
    expect(wasRetriedInRun(before, RUN_START)).toBe(false);
  });

  it('returns true when lastRetryAt is exactly at the run start (inclusive boundary)', () => {
    expect(wasRetriedInRun(RUN_START.toISOString(), RUN_START)).toBe(true);
  });

  it('returns true when lastRetryAt is after the run start window', () => {
    const after = new Date(RUN_START.getTime() + 1000).toISOString();
    expect(wasRetriedInRun(after, RUN_START)).toBe(true);
  });

  it('guards a retry stamped far after the run start even once a short cooldown would have elapsed', () => {
    // Run started, product retried 1 min in; 10 min later the 5-min script cooldown
    // has elapsed — but the product still belongs to this run's window.
    const retriedAt = new Date(RUN_START.getTime() + 1 * 60 * 1000).toISOString();
    expect(wasRetriedInRun(retriedAt, RUN_START)).toBe(true);
  });
});
