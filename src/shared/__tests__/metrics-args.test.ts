import { describe, it, expect } from 'vitest';
import {
  parseMetricsArgs,
  parseMetricEntry,
  parseMetricValue,
  METRIC_FLAGS,
  METRIC_KEYS,
  UPDATE_PERF_USAGE_LINES,
} from '../metrics-args.js';

/**
 * Tests for the `npm run update-perf` parser.
 *
 * The rejection cases are the point. Each one is input the shipped script
 * accepted, reported as "Updated", and then either dropped or wrote into the
 * posted log as-is. Performance figures are typed by hand and `analyzePerformance`
 * only considers videos with `views > 0`, so a silently dropped metric hides the
 * whole video from every ranking while the operator believes it was recorded.
 */
describe('parseMetricsArgs', () => {
  describe('usage', () => {
    it('asks for usage when given no arguments', () => {
      expect(parseMetricsArgs([])).toEqual({ kind: 'usage' });
    });

    it.each(['--help', '-h'])('asks for usage for %s', (flag) => {
      expect(parseMetricsArgs([flag])).toEqual({ kind: 'usage' });
    });
  });

  describe('single-product mode', () => {
    it('collects every metric flag into one update', () => {
      const parsed = parseMetricsArgs(['p1', '--views', '1000', '--likes', '50', '--clicks', '10']);

      expect(parsed).toEqual({
        kind: 'single',
        productId: 'p1',
        metrics: { views: 1000, likes: 50, clicks: 10 },
      });
    });

    it.each(Object.entries(METRIC_FLAGS))('maps %s onto the %s field', (flag, key) => {
      const parsed = parseMetricsArgs(['p1', flag, '7']);

      expect(parsed).toMatchObject({ kind: 'single', metrics: { [key]: 7 } });
    });

    it('rejects a non-numeric value instead of dropping that one flag', () => {
      // Shipped behaviour: this returned { likes: 50 }, wrote it, and printed
      // "Updated performance for: ..." while views stayed at zero.
      expect(parseMetricsArgs(['p1', '--views', 'abc', '--likes', '50'])).toEqual({
        kind: 'error',
        message: 'views must be a number, got "abc".',
      });
    });

    it('rejects an unknown flag instead of ignoring it', () => {
      expect(parseMetricsArgs(['p1', '--view', '900'])).toMatchObject({
        kind: 'error',
        message: expect.stringContaining('Unknown flag "--view"'),
      });
    });

    it('rejects a metric flag left without a value', () => {
      expect(parseMetricsArgs(['p1', '--views', '1000', '--clicks'])).toEqual({
        kind: 'error',
        message: '--clicks requires a value.',
      });
    });

    it('rejects a metric flag followed by another flag rather than a value', () => {
      expect(parseMetricsArgs(['p1', '--views', '--likes', '50'])).toEqual({
        kind: 'error',
        message: '--views requires a value.',
      });
    });

    it('rejects a negative count', () => {
      expect(parseMetricsArgs(['p1', '--likes', '-40'])).toEqual({
        kind: 'error',
        message: 'likes must not be negative, got -40.',
      });
    });

    it('rejects a fractional count', () => {
      expect(parseMetricsArgs(['p1', '--views', '10.5'])).toEqual({
        kind: 'error',
        message: 'views counts whole events, got 10.5.',
      });
    });

    it('accepts a fractional commission, which is currency rather than a count', () => {
      expect(parseMetricsArgs(['p1', '--commission', '12.34'])).toEqual({
        kind: 'single',
        productId: 'p1',
        metrics: { commissionEarned: 12.34 },
      });
    });

    it('accepts zero, which is a real measurement rather than a missing one', () => {
      expect(parseMetricsArgs(['p1', '--views', '0'])).toMatchObject({
        kind: 'single',
        metrics: { views: 0 },
      });
    });

    it('rejects a product id given with no metrics at all', () => {
      expect(parseMetricsArgs(['p1'])).toMatchObject({
        kind: 'error',
        message: expect.stringContaining('No metrics provided'),
      });
    });

    it('rejects a leading flag where a product id belongs', () => {
      expect(parseMetricsArgs(['--views', '1000'])).toMatchObject({
        kind: 'error',
        message: expect.stringContaining('Expected a product id'),
      });
    });
  });

  describe('bulk mode', () => {
    it('takes the path that follows --file', () => {
      expect(parseMetricsArgs(['--file', 'metrics.json'])).toEqual({
        kind: 'bulk',
        filePath: 'metrics.json',
      });
    });

    it('rejects --file with no path', () => {
      expect(parseMetricsArgs(['--file'])).toEqual({
        kind: 'error',
        message: '--file requires a path.',
      });
    });

    it('rejects a second argument after the path rather than ignoring it', () => {
      expect(parseMetricsArgs(['--file', 'a.json', 'b.json'])).toMatchObject({
        kind: 'error',
        message: expect.stringContaining('unexpected argument "b.json"'),
      });
    });
  });
});

describe('parseMetricEntry', () => {
  it('accepts an entry carrying a product id and known metrics', () => {
    expect(parseMetricEntry({ productId: 'p1', views: 1200, likes: 40 }, 0)).toEqual({
      ok: true,
      productId: 'p1',
      metrics: { views: 1200, likes: 40 },
    });
  });

  it('rejects an unknown field instead of writing it into the record', () => {
    // Shipped behaviour: `view` was spread into the performance object as a new
    // key, `views` stayed at zero, and the entry counted as updated.
    expect(parseMetricEntry({ productId: 'p1', view: 5000 }, 0)).toMatchObject({
      ok: false,
      message: expect.stringContaining('unknown field "view"'),
    });
  });

  it('rejects a stray non-metric field copied in from the product record', () => {
    expect(parseMetricEntry({ productId: 'p1', views: 10, productName: 'OOPS' }, 0)).toMatchObject({
      ok: false,
      message: expect.stringContaining('unknown field "productName"'),
    });
  });

  it('converts a quoted number rather than persisting the string', () => {
    // A hand-typed JSON file routinely quotes its numbers; the value is
    // unambiguous, but `"1200"` must not reach a field typed as a number.
    expect(parseMetricEntry({ productId: 'p1', views: '1200' }, 0)).toEqual({
      ok: true,
      productId: 'p1',
      metrics: { views: 1200 },
    });
  });

  it('rejects a negative metric', () => {
    expect(parseMetricEntry({ productId: 'p1', likes: -40 }, 0)).toMatchObject({
      ok: false,
      message: expect.stringContaining('likes must not be negative'),
    });
  });

  it('rejects a null metric value', () => {
    expect(parseMetricEntry({ productId: 'p1', views: null }, 0)).toMatchObject({
      ok: false,
      message: expect.stringContaining('views must be a number, got null'),
    });
  });

  it('rejects an entry with no productId', () => {
    expect(parseMetricEntry({ views: 10 }, 0)).toMatchObject({
      ok: false,
      message: expect.stringContaining('productId must be a non-empty string'),
    });
  });

  it('rejects a blank productId', () => {
    expect(parseMetricEntry({ productId: '   ', views: 10 }, 0)).toMatchObject({
      ok: false,
      message: expect.stringContaining('productId must be a non-empty string'),
    });
  });

  it('rejects an entry carrying a product id and nothing to apply', () => {
    expect(parseMetricEntry({ productId: 'p1' }, 0)).toMatchObject({
      ok: false,
      message: expect.stringContaining('no metrics to apply'),
    });
  });

  it.each([
    ['a string', 'p1'],
    ['null', null],
    ['an array', ['p1']],
  ])('rejects %s where an object belongs', (_label, value) => {
    expect(parseMetricEntry(value, 0)).toMatchObject({
      ok: false,
      message: expect.stringContaining('expected an object'),
    });
  });

  it('locates the offending entry by its one-based position', () => {
    expect(parseMetricEntry({ productId: 'p9', view: 1 }, 4)).toMatchObject({
      ok: false,
      message: expect.stringContaining('entry 5 (p9)'),
    });
  });
});

describe('parseMetricValue', () => {
  it('rejects a value that parses to NaN', () => {
    expect(parseMetricValue('views', 'twelve')).toMatchObject({ ok: false });
  });

  it('rejects Infinity', () => {
    expect(parseMetricValue('views', Infinity)).toMatchObject({ ok: false });
  });

  it('rejects an empty string rather than reading it as zero', () => {
    // Number('') is 0, so an empty cell in a spreadsheet export would otherwise
    // overwrite a real figure with a silent zero.
    expect(parseMetricValue('views', '')).toMatchObject({ ok: false });
  });

  it('rejects a boolean rather than reading it as one', () => {
    expect(parseMetricValue('views', true)).toMatchObject({ ok: false });
  });
});

describe('UPDATE_PERF_USAGE_LINES', () => {
  it('documents every flag the parser accepts', () => {
    const text = UPDATE_PERF_USAGE_LINES.join('\n');

    expect(Object.keys(METRIC_FLAGS).every((flag) => text.includes(flag))).toBe(true);
  });

  it('documents every field a bulk entry may carry', () => {
    const text = UPDATE_PERF_USAGE_LINES.join('\n');

    expect(METRIC_KEYS.every((key) => text.includes(key))).toBe(true);
  });
});
