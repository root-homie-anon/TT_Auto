import { describe, it, expect } from 'vitest';
import {
  DEFAULT_OUTPUT_RETENTION_DAYS,
  OUTPUT_DATE_DIR_PATTERN,
  isDatedOutputDir,
  parseDatedDir,
  staleOutputDirs,
} from '../output-retention.js';

const NOW = new Date('2026-06-17T12:00:00.000Z');

/** A `YYYY-MM-DD` folder name `days` whole days before NOW (UTC). */
function dirDaysAgo(days: number): string {
  return new Date(Date.UTC(2026, 5, 17) - days * 24 * 60 * 60 * 1000)
    .toISOString()
    .slice(0, 10);
}

describe('isDatedOutputDir', () => {
  it('accepts a YYYY-MM-DD name', () => {
    expect(isDatedOutputDir('2026-06-17')).toBe(true);
  });

  it('rejects the ready working folder', () => {
    expect(isDatedOutputDir('ready')).toBe(false);
  });

  it('rejects a non-zero-padded date', () => {
    expect(isDatedOutputDir('2026-6-1')).toBe(false);
  });

  it('rejects a name with a trailing suffix', () => {
    expect(isDatedOutputDir('2026-06-17-final')).toBe(false);
  });
});

describe('parseDatedDir', () => {
  it('parses a valid name to its UTC midnight', () => {
    expect(parseDatedDir('2026-06-17')?.toISOString()).toBe(
      '2026-06-17T00:00:00.000Z',
    );
  });

  it('returns null for a non-dated name', () => {
    expect(parseDatedDir('ready')).toBeNull();
  });

  it('returns null for an impossible calendar date', () => {
    expect(parseDatedDir('2026-02-30')).toBeNull();
  });

  it('returns null for a month out of range', () => {
    expect(parseDatedDir('2026-13-01')).toBeNull();
  });
});

describe('staleOutputDirs', () => {
  it('returns nothing for an empty list', () => {
    expect(staleOutputDirs([], NOW)).toEqual([]);
  });

  it('keeps today (zero days old)', () => {
    expect(staleOutputDirs([dirDaysAgo(0)], NOW)).toEqual([]);
  });

  it('keeps a folder exactly at the retention boundary (strict)', () => {
    expect(
      staleOutputDirs([dirDaysAgo(DEFAULT_OUTPUT_RETENTION_DAYS)], NOW),
    ).toEqual([]);
  });

  it('deletes a folder one day past the retention boundary', () => {
    const name = dirDaysAgo(DEFAULT_OUTPUT_RETENTION_DAYS + 1);
    expect(staleOutputDirs([name], NOW)).toEqual([name]);
  });

  it('keeps a future-dated folder', () => {
    expect(staleOutputDirs([dirDaysAgo(-5)], NOW)).toEqual([]);
  });

  it('never sweeps the non-dated ready folder', () => {
    expect(staleOutputDirs(['ready', dirDaysAgo(99)], NOW)).toEqual([
      dirDaysAgo(99),
    ]);
  });

  it('never sweeps a malformed dated name', () => {
    expect(staleOutputDirs(['2026-02-30', '.DS_Store'], NOW)).toEqual([]);
  });

  it('returns only the stale folders, preserving input order', () => {
    const recent = dirDaysAgo(2);
    const old1 = dirDaysAgo(40);
    const old2 = dirDaysAgo(31);
    expect(staleOutputDirs([old1, recent, old2], NOW)).toEqual([old1, old2]);
  });

  it('honors a custom retention window', () => {
    const name = dirDaysAgo(8);
    expect(staleOutputDirs([name], NOW, 7)).toEqual([name]);
    expect(staleOutputDirs([dirDaysAgo(7)], NOW, 7)).toEqual([]);
  });

  it('with a zero-day window deletes everything before today but keeps today', () => {
    expect(staleOutputDirs([dirDaysAgo(0), dirDaysAgo(1)], NOW, 0)).toEqual([
      dirDaysAgo(1),
    ]);
  });

  it('throws on a negative retention window', () => {
    expect(() => staleOutputDirs([dirDaysAgo(1)], NOW, -1)).toThrow(RangeError);
  });

  it('throws on a non-finite retention window', () => {
    expect(() => staleOutputDirs([dirDaysAgo(1)], NOW, Number.NaN)).toThrow(
      RangeError,
    );
  });
});

describe('contract drift guards', () => {
  it('default retention is 30 days', () => {
    expect(DEFAULT_OUTPUT_RETENTION_DAYS).toBe(30);
  });

  it('pins the dated-folder pattern', () => {
    expect(OUTPUT_DATE_DIR_PATTERN.source).toBe('^\\d{4}-\\d{2}-\\d{2}$');
  });
});
