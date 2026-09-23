import { describe, it, expect } from 'vitest';
import {
  selectRetryCandidates,
  resolveRetryInputs,
  shouldRecordFailure,
} from '../retry-runner.js';
import {
  isStructuralFailure,
  FFMPEG_HALT_SUBSTRING,
  MISSING_MANIFEST_FOR_SCRIPT,
  MISSING_MANIFEST_FOR_VIDEO,
  MISSING_SCRIPT_FOR_VIDEO,
} from '../retry-policy.js';
import type { FailRecord, ProductStatus, QueuedProduct } from '../types.js';

function product(
  overrides: Partial<QueuedProduct> & { id: string; status: ProductStatus },
): QueuedProduct {
  return {
    productName: 'Magnesium Glycinate 500mg',
    tiktokShopId: `shop-${overrides.id}`,
    soldCount: 0,
    price: '19.99',
    commissionRate: 0.2,
    score: 80,
    queuedAt: '2026-09-01T00:00:00.000Z',
    ...overrides,
  } as QueuedProduct;
}

function failRecord(status: ProductStatus, error: string): FailRecord {
  return { status, error, timestamp: '2026-09-01T00:00:00.000Z', attempt: 1 } as FailRecord;
}

describe('selectRetryCandidates', () => {
  it('returns the whole eligible set when no filter is given', () => {
    const eligible = [product({ id: 'a', status: 'assets_failed' })];

    expect(selectRetryCandidates({ eligible }).selected).toHaveLength(1);
  });

  it('keeps only the requested status', () => {
    const eligible = [
      product({ id: 'a', status: 'assets_failed' }),
      product({ id: 'b', status: 'script_failed' }),
    ];

    const { selected } = selectRetryCandidates({ eligible, statusFilter: 'script_failed' });

    expect(selected.map((p) => p.id)).toEqual(['b']);
  });

  it('matches a product filter against the shop id', () => {
    const eligible = [
      product({ id: 'a', status: 'assets_failed' }),
      product({ id: 'b', status: 'assets_failed' }),
    ];

    const { selected } = selectRetryCandidates({ eligible, productFilter: 'shop-b' });

    expect(selected.map((p) => p.id)).toEqual(['b']);
  });

  it('matches a product filter against the queue id', () => {
    const eligible = [
      product({ id: 'a', status: 'assets_failed' }),
      product({ id: 'b', status: 'assets_failed' }),
    ];

    const { selected } = selectRetryCandidates({ eligible, productFilter: 'b' });

    expect(selected.map((p) => p.id)).toEqual(['b']);
  });

  it('preserves the eligible set order', () => {
    const eligible = [
      product({ id: 'c', status: 'assets_failed' }),
      product({ id: 'a', status: 'assets_failed' }),
      product({ id: 'b', status: 'assets_failed' }),
    ];

    expect(selectRetryCandidates({ eligible }).selected.map((p) => p.id)).toEqual([
      'c',
      'a',
      'b',
    ]);
  });

  describe('the ffmpeg halt', () => {
    const halted = product({
      id: 'v',
      status: 'video_failed',
      failHistory: [failRecord('video_failed', FFMPEG_HALT_SUBSTRING)],
    });

    it('reports the halt when a video product carries the signature', () => {
      expect(selectRetryCandidates({ eligible: [halted] }).ffmpegHalted).toBe(true);
    });

    it('drops every video product from the sweep, not just the one that halted', () => {
      const other = product({
        id: 'v2',
        status: 'video_failed',
        failHistory: [failRecord('video_failed', 'Render timed out')],
      });

      const { selected } = selectRetryCandidates({ eligible: [halted, other] });

      expect(selected).toHaveLength(0);
    });

    it('leaves the other stages alone', () => {
      const assets = product({ id: 'a', status: 'assets_failed' });

      const { selected } = selectRetryCandidates({ eligible: [halted, assets] });

      expect(selected.map((p) => p.id)).toEqual(['a']);
    });

    it('does not halt when no video product carries the signature', () => {
      const other = product({
        id: 'v2',
        status: 'video_failed',
        failHistory: [failRecord('video_failed', 'Render timed out')],
      });

      expect(selectRetryCandidates({ eligible: [other] }).ffmpegHalted).toBe(false);
    });

    // Order is the property under test: the filters run first, so a sweep the
    // operator already narrowed away from the video stage cannot halt.
    it('does not halt when a status filter already excluded the video stage', () => {
      const assets = product({ id: 'a', status: 'assets_failed' });

      const { selected, ffmpegHalted } = selectRetryCandidates({
        eligible: [halted, assets],
        statusFilter: 'assets_failed',
      });

      expect(ffmpegHalted).toBe(false);
      expect(selected.map((p) => p.id)).toEqual(['a']);
    });

    it('still halts when a product filter selected only the halted product', () => {
      const { selected, ffmpegHalted } = selectRetryCandidates({
        eligible: [halted],
        productFilter: 'shop-v',
      });

      expect(ffmpegHalted).toBe(true);
      expect(selected).toHaveLength(0);
    });
  });
});

describe('resolveRetryInputs', () => {
  it('needs nothing on disk to retry the assets stage', () => {
    const resolution = resolveRetryInputs({
      failedStatus: 'assets_failed',
      hasManifest: false,
      hasScript: false,
    });

    expect(resolution.kind).toBe('ready');
  });

  it('starts the script stage when the manifest is on disk', () => {
    const resolution = resolveRetryInputs({
      failedStatus: 'script_failed',
      hasManifest: true,
      hasScript: false,
    });

    expect(resolution.kind).toBe('ready');
  });

  it('names the manifest when the script stage cannot find it', () => {
    const resolution = resolveRetryInputs({
      failedStatus: 'script_failed',
      hasManifest: false,
      hasScript: false,
    });

    expect(resolution).toEqual({
      kind: 'missing',
      missing: 'manifest',
      failureError: MISSING_MANIFEST_FOR_SCRIPT,
    });
  });

  it('starts the video stage when both inputs are on disk', () => {
    const resolution = resolveRetryInputs({
      failedStatus: 'video_failed',
      hasManifest: true,
      hasScript: true,
    });

    expect(resolution.kind).toBe('ready');
  });

  it('names the script when the video stage has a manifest but no script', () => {
    const resolution = resolveRetryInputs({
      failedStatus: 'video_failed',
      hasManifest: true,
      hasScript: false,
    });

    expect(resolution).toEqual({
      kind: 'missing',
      missing: 'script',
      failureError: MISSING_SCRIPT_FOR_VIDEO,
    });
  });

  it('reports the manifest first when the video stage has neither input', () => {
    const resolution = resolveRetryInputs({
      failedStatus: 'video_failed',
      hasManifest: false,
      hasScript: false,
    });

    expect(resolution).toEqual({
      kind: 'missing',
      missing: 'manifest',
      failureError: MISSING_MANIFEST_FOR_VIDEO,
    });
  });

  // The guard this module exists for. Each recorded error has to be a structural
  // signature for its OWN stage, or the product spends its whole attempt budget
  // re-reading a file that will never appear and then dies reporting
  // `max_attempts_exceeded` — a false account of why it died.
  describe('every recorded error dead-letters its own stage', () => {
    it('the script stage manifest error is structural for script_failed', () => {
      expect(isStructuralFailure('script_failed', MISSING_MANIFEST_FOR_SCRIPT)).toBe(true);
    });

    it('the video stage manifest error is structural for video_failed', () => {
      expect(isStructuralFailure('video_failed', MISSING_MANIFEST_FOR_VIDEO)).toBe(true);
    });

    it('the video stage script error is structural for video_failed', () => {
      expect(isStructuralFailure('video_failed', MISSING_SCRIPT_FOR_VIDEO)).toBe(true);
    });

    // Positive control: the assertions above would pass vacuously if
    // isStructuralFailure returned true for anything.
    it('an ordinary stage error is not structural', () => {
      expect(isStructuralFailure('video_failed', 'Render timed out')).toBe(false);
    });

    // The two stages use different wording for the same missing manifest, and
    // that is deliberate — each belongs to its own stage's list. Crossing them
    // over is what a well-meaning unification would do.
    it('the script stage wording does not dead-letter the video stage', () => {
      expect(isStructuralFailure('video_failed', MISSING_MANIFEST_FOR_SCRIPT)).toBe(false);
    });

    it('the video stage wording does not dead-letter the script stage', () => {
      expect(isStructuralFailure('script_failed', MISSING_MANIFEST_FOR_VIDEO)).toBe(false);
    });
  });
});

describe('shouldRecordFailure', () => {
  it('records when the stage appended nothing', () => {
    expect(shouldRecordFailure(2, 2)).toBe(true);
  });

  it('stays quiet when the stage appended its own record', () => {
    expect(shouldRecordFailure(2, 3)).toBe(false);
  });

  it('records the first failure a product ever had', () => {
    expect(shouldRecordFailure(0, 0)).toBe(true);
  });
});
