import { describe, it, expect } from 'vitest';
import { parseRetryArgs, RETRY_USAGE_LINES } from '../retry-args.js';
import { RETRYABLE_STATUSES } from '../retry-policy.js';

/**
 * Tests for the `npm run retry` argument parser.
 *
 * Every rejection case here is a flag that previously parsed "successfully" and
 * then did nothing — the failure mode the retry sweep can least afford, because an
 * operator only runs it when the pipeline is already broken and a silent no-op
 * sends them hunting a second fault.
 */
describe('parseRetryArgs', () => {
  describe('no arguments', () => {
    it('retries every eligible product when given no arguments', () => {
      expect(parseRetryArgs([])).toEqual({
        kind: 'run',
        statusFilter: null,
        productFilter: null,
        cliOverrides: undefined,
        dryRun: false,
      });
    });
  });

  describe('--status', () => {
    it.each(RETRYABLE_STATUSES)('accepts the retryable status %s', (status) => {
      const parsed = parseRetryArgs(['--status', status]);
      expect(parsed).toMatchObject({ kind: 'run', statusFilter: status });
    });

    it('rejects a status no product can ever carry', () => {
      expect(parseRetryArgs(['--status', 'assets-failed'])).toMatchObject({ kind: 'error' });
    });

    it('names the accepted statuses when rejecting one', () => {
      const parsed = parseRetryArgs(['--status', 'nope']);
      expect(parsed).toMatchObject({
        message: `--status must be one of ${RETRYABLE_STATUSES.join(', ')}, got "nope".`,
      });
    });

    it('rejects a non-retryable but otherwise real product status', () => {
      // `dead_letter` is a real ProductStatus, just not one the sweep can retry —
      // filtering on it would report an empty run rather than say so.
      expect(parseRetryArgs(['--status', 'dead_letter'])).toMatchObject({ kind: 'error' });
    });

    it('rejects --status with no value rather than running unfiltered', () => {
      expect(parseRetryArgs(['--status'])).toMatchObject({ kind: 'error' });
    });

    it('does not treat a following flag as the status value', () => {
      expect(parseRetryArgs(['--status', '--dry-run'])).toMatchObject({
        message: '--status requires a value.',
      });
    });
  });

  describe('--product', () => {
    it('carries the product filter through verbatim', () => {
      expect(parseRetryArgs(['--product', 'shop-42'])).toMatchObject({ productFilter: 'shop-42' });
    });

    it('rejects --product with no value', () => {
      expect(parseRetryArgs(['--product'])).toMatchObject({ kind: 'error' });
    });
  });

  describe('--max-attempts', () => {
    it('applies one cap across all three stages', () => {
      expect(parseRetryArgs(['--max-attempts', '5'])).toMatchObject({
        cliOverrides: { maxAttempts: { assets: 5, script: 5, video: 5 } },
      });
    });

    it('rejects a non-numeric cap rather than letting NaN remove the limit', () => {
      expect(parseRetryArgs(['--max-attempts', 'lots'])).toMatchObject({ kind: 'error' });
    });

    it('rejects a zero cap, which would retry nothing', () => {
      expect(parseRetryArgs(['--max-attempts', '0'])).toMatchObject({ kind: 'error' });
    });

    it('rejects a fractional cap', () => {
      expect(parseRetryArgs(['--max-attempts', '2.5'])).toMatchObject({ kind: 'error' });
    });

    it('rejects a negative cap', () => {
      expect(parseRetryArgs(['--max-attempts', '-1'])).toMatchObject({ kind: 'error' });
    });
  });

  describe('--dry-run', () => {
    it('sets dryRun when the flag is present', () => {
      expect(parseRetryArgs(['--dry-run'])).toMatchObject({ dryRun: true });
    });

    it('rejects a misspelled --dry-run instead of retrying for real', () => {
      expect(parseRetryArgs(['--dryrun'])).toMatchObject({ kind: 'error' });
    });
  });

  describe('--help', () => {
    it('reports help for --help', () => {
      expect(parseRetryArgs(['--help'])).toEqual({ kind: 'help' });
    });

    it('reports help for -h', () => {
      expect(parseRetryArgs(['-h'])).toEqual({ kind: 'help' });
    });

    it('reports help even when it follows other flags', () => {
      expect(parseRetryArgs(['--dry-run', '--help'])).toEqual({ kind: 'help' });
    });

    it('documents every status --status will accept', () => {
      const usage = RETRY_USAGE_LINES.join('\n');
      expect(RETRYABLE_STATUSES.every((s) => usage.includes(s))).toBe(true);
    });
  });

  describe('unknown arguments', () => {
    it('rejects an unrecognised flag', () => {
      expect(parseRetryArgs(['--force'])).toMatchObject({ kind: 'error' });
    });

    it('rejects a bare positional argument', () => {
      // `npm run retry shop-42` — plausible, and previously an unfiltered sweep of
      // the whole queue rather than the one product the operator named.
      expect(parseRetryArgs(['shop-42'])).toMatchObject({ kind: 'error' });
    });

    it('points an unknown argument at --help', () => {
      expect(parseRetryArgs(['--force'])).toMatchObject({
        message: 'Unknown argument "--force". Run with --help for usage.',
      });
    });
  });

  describe('combinations', () => {
    it('carries every flag through together', () => {
      expect(
        parseRetryArgs(['--status', 'video_failed', '--product', 'shop-9', '--max-attempts', '4', '--dry-run']),
      ).toEqual({
        kind: 'run',
        statusFilter: 'video_failed',
        productFilter: 'shop-9',
        cliOverrides: { maxAttempts: { assets: 4, script: 4, video: 4 } },
        dryRun: true,
      });
    });

    it('lets the last --status win when repeated', () => {
      expect(
        parseRetryArgs(['--status', 'assets_failed', '--status', 'script_failed']),
      ).toMatchObject({ statusFilter: 'script_failed' });
    });

    it('rejects the whole command when one flag in a valid run is bad', () => {
      expect(parseRetryArgs(['--dry-run', '--max-attempts', 'x'])).toMatchObject({ kind: 'error' });
    });

    it('rejects a product value that looks like a flag', () => {
      // The trade: a tiktokShopId beginning with "-" cannot be passed. That is worth
      // it, because the alternative is `--product --dry-run` swallowing the flag and
      // running a real sweep against a product named "--dry-run".
      expect(parseRetryArgs(['--product', '-42'])).toMatchObject({ kind: 'error' });
    });
  });
});
