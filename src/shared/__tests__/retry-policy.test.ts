import { describe, it, expect } from 'vitest';

import {
  DEFAULT_STAGE_POLICIES,
  FFMPEG_HALT_SUBSTRING,
  RETRYABLE_STATUSES,
  hasFfmpegHalt,
  isRetryableStatus,
  isStructuralFailure,
  mergeRetryOverrides,
  planFailureOutcome,
  resolvePolicy,
  retryOverridesFromConfig,
  retryStage,
  wasRetriedInRun,
  type FailedStatus,
} from '../retry-policy.js';
import { loadConfig } from '../config.js';
import type { FailRecord } from '../types.js';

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

  /*
   * An unparseable `lastRetryAt` — the stamp is read straight off product-queue.json
   * with no validation, so an older file format or a hand-edit lands here.
   *
   * Every comparison against NaN is false, so the original `>=` answered "not retried
   * during this run" for all three of these and silently repealed the invariant this
   * guard exists to hold. A guard that cannot verify must not authorize, so an unknown
   * stamp now reads as "already retried". The per-stage cooldown in
   * `getRetryableProducts` deliberately does NOT fail closed the same way — see its
   * own tests in retry-sweep.test.ts for why failing closed there would strand the
   * product instead of self-healing it.
   */
  it.each(['not-a-date', 'yesterday', '2026-13-45T99:99:99Z'])(
    'guards out a product whose lastRetryAt cannot be parsed (%s)',
    (corrupt) => {
      expect(wasRetriedInRun(corrupt, RUN_START)).toBe(true);
    },
  );

  // The control for the three above: the guard must still be ABLE to return false, or
  // they would pass against a function that was hard-wired to true.
  it('still reports a parseable pre-window retry as outside this run', () => {
    const before = new Date(RUN_START.getTime() - 60 * 1000).toISOString();
    expect(wasRetriedInRun(before, RUN_START)).toBe(false);
  });

  // An absent stamp and an unparseable one are now treated OPPOSITELY, which is the
  // whole point: absent means "never retried", corrupt means "cannot tell".
  it('distinguishes an absent stamp from an unparseable one', () => {
    expect(wasRetriedInRun(undefined, RUN_START)).toBe(false);
    expect(wasRetriedInRun('not-a-date', RUN_START)).toBe(true);
  });

  // A date-shaped but non-ISO stamp PARSES (to 2026-07-10 under US month/day order)
  // rather than failing, so it is not rescued by the isFinite guard and is not meant to
  // be. Pinned so the distinction between "corrupt" and "misparsed" stays visible: this
  // one is answered by arithmetic on a real timestamp.
  it('treats a non-ISO but parseable stamp as a real timestamp, not as corrupt', () => {
    // 2026-05-10 under US month/day order — a real timestamp, and one that falls BEFORE
    // RUN_START, so it answers `false` where a corrupt stamp answers `true`. That is
    // what makes this a distinction rather than a coincidence.
    const nonIso = '05/10/2026 11:30';
    expect(Number.isFinite(new Date(nonIso).getTime())).toBe(true);
    expect(wasRetriedInRun(nonIso, RUN_START)).toBe(false);
  });
});

// ─── §6 stage-wide ffmpeg halt ────────────────────────────────────────────────

describe('hasFfmpegHalt (§6 environmental halt)', () => {
  const videoFail = (error: string): FailRecord => ({
    status: 'video_failed',
    error,
    timestamp: '2026-08-26T10:00:00.000Z',
    attempt: 1,
  });

  it('returns false for an empty candidate list', () => {
    expect(hasFfmpegHalt([])).toBe(false);
  });

  it('returns true when a video_failed product last failed on the ffmpeg signature', () => {
    const products = [
      { status: 'video_failed' as const, failHistory: [videoFail(`assembly aborted: ${FFMPEG_HALT_SUBSTRING}`)] },
    ];
    expect(hasFfmpegHalt(products)).toBe(true);
  });

  it('returns false when a later video failure superseded the ffmpeg one', () => {
    const products = [
      {
        status: 'video_failed' as const,
        failHistory: [videoFail(FFMPEG_HALT_SUBSTRING), videoFail('encode exited 1')],
      },
    ];
    expect(hasFfmpegHalt(products)).toBe(false);
  });

  it('ignores an ffmpeg record on a product that has already moved off video_failed', () => {
    const products = [
      { status: 'dead_letter' as const, failHistory: [videoFail(FFMPEG_HALT_SUBSTRING)] },
    ];
    expect(hasFfmpegHalt(products)).toBe(false);
  });

  it('returns false for a video_failed product with no fail history at all', () => {
    expect(hasFfmpegHalt([{ status: 'video_failed' as const, failHistory: undefined }])).toBe(false);
  });
});

// ─── §5 escalation after a failed retry attempt ───────────────────────────────

describe('planFailureOutcome (§5 escalation)', () => {
  const NOW = '2026-08-26T12:00:00.000Z';

  const failures = (status: FailedStatus, count: number, error = 'upstream 503'): FailRecord[] =>
    Array.from({ length: count }, (_unused, index) => ({
      status,
      error,
      timestamp: NOW,
      attempt: index + 1,
    }));

  const plan = (overrides: Partial<Parameters<typeof planFailureOutcome>[0]> = {}) =>
    planFailureOutcome({
      failedStatus: 'assets_failed',
      failHistory: failures('assets_failed', 1),
      error: 'upstream 503',
      attempt: 1,
      timestamp: NOW,
      ...overrides,
    });

  it('leaves the product at its failed status while the stage cap has room', () => {
    expect(plan().status).toBe('assets_failed');
  });

  it('writes no escalation record while the stage cap has room', () => {
    expect(plan().escalation).toBeNull();
  });

  it('escalates to dead_letter once the stage cap is reached', () => {
    expect(plan({ failHistory: failures('assets_failed', 3) }).status).toBe('dead_letter');
  });

  it('names the exhausted stage in the escalation record', () => {
    const outcome = plan({ failHistory: failures('assets_failed', 3), attempt: 4 });
    expect(outcome.escalation).toEqual({
      status: 'dead_letter',
      error: 'max_attempts_exceeded:assets',
      timestamp: NOW,
      attempt: 4,
    });
  });

  it('counts only the records matching the current failed status', () => {
    const history = [...failures('assets_failed', 3), ...failures('script_failed', 1)];
    const outcome = plan({ failedStatus: 'script_failed', failHistory: history });
    expect(outcome.status).toBe('script_failed');
  });

  it('escalates video failures at the stricter default cap of two', () => {
    const outcome = plan({ failedStatus: 'video_failed', failHistory: failures('video_failed', 2) });
    expect(outcome.status).toBe('dead_letter');
  });

  it('honours a config override that raises the stage cap', () => {
    const outcome = plan({
      failHistory: failures('assets_failed', 3),
      overrides: { maxAttempts: { assets: 5 } },
    });
    expect(outcome.status).toBe('assets_failed');
  });

  it('honours a config override that lowers the stage cap', () => {
    const outcome = plan({ overrides: { maxAttempts: { assets: 1 } } });
    expect(outcome.status).toBe('dead_letter');
  });

  it('dead-letters a structural failure immediately, with attempts still unspent', () => {
    const outcome = plan({ error: 'Insufficient images for product 42' });
    expect(outcome.status).toBe('dead_letter');
  });

  it('does not claim max_attempts_exceeded when a structural failure ended it', () => {
    expect(plan({ error: 'Insufficient images for product 42' }).escalation).toBeNull();
  });

  it('keeps an ffmpeg-missing product retryable even at the stage cap, because the fault is the host, not the product', () => {
    const outcome = plan({
      failedStatus: 'video_failed',
      failHistory: failures('video_failed', 2),
      error: `assembly aborted: ${FFMPEG_HALT_SUBSTRING}`,
    });
    expect(outcome.status).toBe('video_failed');
  });
});

// ─── stage identity helpers ───────────────────────────────────────────────────

describe('retryStage', () => {
  it('maps each failed status to the config-override key for its stage', () => {
    expect(RETRYABLE_STATUSES.map(retryStage)).toEqual(['assets', 'script', 'video']);
  });
});

describe('isRetryableStatus', () => {
  it('accepts the three statuses the retry runner acts on', () => {
    expect(RETRYABLE_STATUSES.every(isRetryableStatus)).toBe(true);
  });

  it('rejects a terminal status so a dead-lettered product is never re-run', () => {
    expect(isRetryableStatus('dead_letter')).toBe(false);
  });
});

// ─── config.json → overrides ──────────────────────────────────────────────────

describe('retryOverridesFromConfig', () => {
  it('reads a per-stage cap out of the config block', () => {
    const { overrides } = retryOverridesFromConfig({ maxAttempts: { video: 5 } });

    expect(overrides?.maxAttempts).toEqual({ video: 5 });
  });

  it('reads a per-stage cooldown out of the config block', () => {
    const { overrides } = retryOverridesFromConfig({ cooldownMinutes: { assets: 90 } });

    expect(overrides?.cooldownMinutes).toEqual({ assets: 90 });
  });

  it('returns no overrides when the block is absent', () => {
    expect(retryOverridesFromConfig(undefined).overrides).toBeUndefined();
  });

  // A cap that silently stops existing is the --max-attempts NaN bug in a new place.
  it('drops a non-numeric cap rather than passing NaN into the comparison', () => {
    const { overrides } = retryOverridesFromConfig({ maxAttempts: { video: 'lots' } });

    expect(overrides).toBeUndefined();
  });

  it('drops a zero cap, which would mean no attempt is ever allowed', () => {
    expect(retryOverridesFromConfig({ maxAttempts: { assets: 0 } }).overrides).toBeUndefined();
  });

  it('drops a fractional cap, since an attempt is not divisible', () => {
    expect(retryOverridesFromConfig({ maxAttempts: { script: 2.5 } }).overrides).toBeUndefined();
  });

  it('drops a negative cooldown, which would put the next attempt in the past', () => {
    expect(
      retryOverridesFromConfig({ cooldownMinutes: { video: -10 } }).overrides,
    ).toBeUndefined();
  });

  it('accepts a zero cooldown, which legitimately means retry immediately', () => {
    const { overrides } = retryOverridesFromConfig({ cooldownMinutes: { script: 0 } });

    expect(overrides?.cooldownMinutes).toEqual({ script: 0 });
  });

  it('names the rejected key so an operator learns their edit did nothing', () => {
    const { warnings } = retryOverridesFromConfig({ maxAttempts: { video: 'lots' } });

    expect(warnings).toEqual([
      { key: 'retry.maxAttempts.video', value: 'lots', reason: 'not a positive integer' },
    ]);
  });

  it('keeps the valid siblings of a rejected value', () => {
    const { overrides } = retryOverridesFromConfig({
      maxAttempts: { assets: 7, video: -1 },
    });

    expect(overrides?.maxAttempts).toEqual({ assets: 7 });
  });

  it('rejects a retry block that is not an object at all', () => {
    expect(retryOverridesFromConfig('yes').warnings).toEqual([
      { key: 'retry', value: 'yes', reason: 'not an object' },
    ]);
  });
});

describe('mergeRetryOverrides', () => {
  it('lets the higher layer win on a value both set', () => {
    const merged = mergeRetryOverrides(
      { maxAttempts: { video: 2 } },
      { maxAttempts: { video: 9 } },
    );

    expect(merged?.maxAttempts?.video).toBe(9);
  });

  // A CLI flag that names only maxAttempts must not discard a configured cooldown.
  it('keeps a lower-layer field the higher layer never mentions', () => {
    const merged = mergeRetryOverrides(
      { cooldownMinutes: { assets: 90 } },
      { maxAttempts: { assets: 9 } },
    );

    expect(merged?.cooldownMinutes?.assets).toBe(90);
  });

  it('keeps a lower-layer stage the higher layer never mentions', () => {
    const merged = mergeRetryOverrides(
      { maxAttempts: { assets: 7 } },
      { maxAttempts: { video: 9 } },
    );

    expect(merged?.maxAttempts).toEqual({ assets: 7, video: 9 });
  });

  it('returns the higher layer when there is nothing underneath', () => {
    expect(mergeRetryOverrides(undefined, { maxAttempts: { video: 9 } })?.maxAttempts).toEqual({
      video: 9,
    });
  });

  it('returns the lower layer when nothing is layered on top', () => {
    expect(mergeRetryOverrides({ maxAttempts: { video: 2 } }, undefined)?.maxAttempts).toEqual({
      video: 2,
    });
  });
});

describe('the shipped config.json retry block', () => {
  // The block exists so the key is discoverable and tunable, not to change behaviour.
  // If it ever disagrees with the decision table, one of the two is a silent policy change.
  it('resolves to exactly the defaults it was seeded from', () => {
    const { overrides, warnings } = retryOverridesFromConfig(loadConfig().retry);

    expect(warnings).toEqual([]);
    for (const status of RETRYABLE_STATUSES) {
      expect(resolvePolicy(status, overrides)).toEqual(DEFAULT_STAGE_POLICIES[status]);
    }
  });
});

// ─── resolvePolicy ────────────────────────────────────────────────────────────

// resolvePolicy and isStructuralFailure are both load-bearing in `state.ts`'s
// retry-eligibility filter (lines 148 and 157) and in `run-retry.ts`, but until
// now only one assertion touched either: the shipped-config check above, which
// passes whenever overrides are absent. These cover the override arithmetic and
// the signature matching directly.

describe('resolvePolicy', () => {
  it('returns the decision-table defaults when no overrides are supplied', () => {
    expect(resolvePolicy('video_failed')).toEqual(DEFAULT_STAGE_POLICIES.video_failed);
  });

  it('returns the defaults when the overrides object is empty', () => {
    expect(resolvePolicy('assets_failed', {})).toEqual(DEFAULT_STAGE_POLICIES.assets_failed);
  });

  it('keys maxAttempts overrides by stage name, not by failed status', () => {
    expect(resolvePolicy('assets_failed', { maxAttempts: { assets: 9 } }).maxAttempts).toBe(9);
  });

  it('keys cooldownMinutes overrides by stage name, not by failed status', () => {
    expect(resolvePolicy('script_failed', { cooldownMinutes: { script: 11 } }).cooldownMinutes)
      .toBe(11);
  });

  it('leaves cooldownMinutes at the default when only maxAttempts is overridden', () => {
    expect(resolvePolicy('video_failed', { maxAttempts: { video: 5 } }).cooldownMinutes)
      .toBe(DEFAULT_STAGE_POLICIES.video_failed.cooldownMinutes);
  });

  it('leaves maxAttempts at the default when only cooldownMinutes is overridden', () => {
    expect(resolvePolicy('video_failed', { cooldownMinutes: { video: 5 } }).maxAttempts)
      .toBe(DEFAULT_STAGE_POLICIES.video_failed.maxAttempts);
  });

  it('does not let one stage\'s override leak into another stage', () => {
    expect(resolvePolicy('video_failed', { maxAttempts: { assets: 99 } }).maxAttempts)
      .toBe(DEFAULT_STAGE_POLICIES.video_failed.maxAttempts);
  });

  // `?? base` rather than `|| base`: 0 means "never retry this stage", which is a
  // legitimate way to switch a stage off from config. `||` would silently restore
  // the default and keep retrying the stage the operator just disabled.
  it('honours an explicit maxAttempts of 0 rather than falling back to the default', () => {
    expect(resolvePolicy('assets_failed', { maxAttempts: { assets: 0 } }).maxAttempts).toBe(0);
  });

  it('honours an explicit cooldownMinutes of 0 rather than falling back to the default', () => {
    expect(resolvePolicy('assets_failed', { cooldownMinutes: { assets: 0 } }).cooldownMinutes)
      .toBe(0);
  });

  it('carries the structural list through unchanged, since config cannot override it', () => {
    expect(resolvePolicy('video_failed', { maxAttempts: { video: 1 } }).structural)
      .toEqual(DEFAULT_STAGE_POLICIES.video_failed.structural);
  });

  it('carries retryableTo through unchanged, since config cannot override it', () => {
    expect(resolvePolicy('script_failed', { maxAttempts: { script: 1 } }).retryableTo)
      .toBe(DEFAULT_STAGE_POLICIES.script_failed.retryableTo);
  });
});

// ─── isStructuralFailure ──────────────────────────────────────────────────────

describe('isStructuralFailure', () => {
  it('matches a signature that is the whole error string', () => {
    expect(isStructuralFailure('assets_failed', 'Insufficient images')).toBe(true);
  });

  // The contract is `String.includes`, not equality — real errors arrive wrapped
  // in context ("Product shop-1: Insufficient images (2 of 5)").
  it('matches a signature embedded in a longer error string', () => {
    expect(isStructuralFailure('assets_failed', 'Product shop-1: Insufficient images (2 of 5)'))
      .toBe(true);
  });

  it('does not match an unrelated error', () => {
    expect(isStructuralFailure('assets_failed', 'ETIMEDOUT fetching image')).toBe(false);
  });

  it('does not match an empty error string', () => {
    expect(isStructuralFailure('video_failed', '')).toBe(false);
  });

  // Signatures are scoped per stage. "Asset manifest not found" is structural for
  // the script stage, which reads the manifest; the assets stage is what *writes*
  // it, so the same text there is an ordinary failure and stays retryable.
  it('does not treat another stage\'s signature as structural', () => {
    expect(isStructuralFailure('assets_failed', 'Asset manifest not found')).toBe(false);
  });

  it('matches the second signature in a stage that declares several', () => {
    expect(isStructuralFailure('script_failed', 'Asset validation failed')).toBe(true);
  });

  it('treats the ffmpeg halt sentinel as structural for the video stage', () => {
    expect(isStructuralFailure('video_failed', FFMPEG_HALT_SUBSTRING)).toBe(true);
  });

  it('matches a later video signature, not just the first in the list', () => {
    expect(isStructuralFailure('video_failed', 'Input validation failed')).toBe(true);
  });

  // Matching is case-sensitive. Pinned so a future signature edit that changes
  // capitalisation is a failing test rather than a silently dead rule.
  it('is case-sensitive, so a differently-cased error is not structural', () => {
    expect(isStructuralFailure('assets_failed', 'insufficient images')).toBe(false);
  });
});
