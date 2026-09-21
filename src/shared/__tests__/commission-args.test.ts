import { describe, it, expect } from 'vitest';
import {
  parseCommissionArgs,
  parseCommissionEntry,
  parseRate,
} from '../commission-args.js';

describe('parseRate', () => {
  it('accepts a decimal share', () => {
    expect(parseRate(0.15)).toEqual({ ok: true, rate: 0.15 });
  });

  it('accepts the zero boundary', () => {
    expect(parseRate(0)).toEqual({ ok: true, rate: 0 });
  });

  it('accepts the one boundary', () => {
    expect(parseRate(1)).toEqual({ ok: true, rate: 1 });
  });

  // The shipped guard was `rate < 0 || rate > 1`. Both comparisons are false for
  // a non-numeric string, so "abc" passed it and was stored verbatim.
  it('rejects a non-numeric string that the old range guard let through', () => {
    expect(parseRate('abc')).toEqual({
      ok: false,
      message: 'rate must be a number, got "abc"',
    });
  });

  // This one is worse than "abc": it coerces cleanly, prints a plausible 15.0%,
  // and lands a string in a field typed `number | null`.
  it('rejects a quoted number rather than storing a string as a rate', () => {
    expect(parseRate('0.15')).toEqual({
      ok: false,
      message: 'rate must be a number, got "0.15"',
    });
  });

  it('rejects undefined, which the old guard stored and JSON.stringify then dropped', () => {
    expect(parseRate(undefined)).toEqual({
      ok: false,
      message: 'rate must be a number, got undefined',
    });
  });

  it('rejects null', () => {
    expect(parseRate(null)).toEqual({ ok: false, message: 'rate must be a number, got null' });
  });

  // `true < 0` and `true > 1` are both false, so a bare range check reads a
  // boolean as a valid rate of one.
  it('rejects a boolean', () => {
    expect(parseRate(true)).toEqual({ ok: false, message: 'rate must be a number, got true' });
  });

  it('rejects an object', () => {
    expect(parseRate({})).toEqual({ ok: false, message: 'rate must be a number, got an object' });
  });

  it('rejects NaN', () => {
    expect(parseRate(NaN)).toEqual({
      ok: false,
      message: 'rate must be a finite number, got NaN',
    });
  });

  it('rejects Infinity', () => {
    expect(parseRate(Infinity)).toEqual({
      ok: false,
      message: 'rate must be a finite number, got Infinity',
    });
  });

  it('rejects a negative rate', () => {
    expect(parseRate(-0.1)).toEqual({
      ok: false,
      message: 'rate -0.1 is out of range — must be between 0 and 1',
    });
  });

  it('rejects a rate above one', () => {
    expect(parseRate(1.5)).toEqual({
      ok: false,
      message: 'rate 1.5 is out of range — must be between 0 and 1',
    });
  });

  it('rejects a percentage typed as a whole number', () => {
    expect(parseRate(15).ok).toBe(false);
  });
});

describe('parseCommissionEntry', () => {
  it('accepts a well-formed entry', () => {
    expect(parseCommissionEntry({ productId: 'p1', rate: 0.15 }, 0)).toEqual({
      ok: true,
      productId: 'p1',
      rate: 0.15,
    });
  });

  it('numbers the entry from one in its message', () => {
    const parsed = parseCommissionEntry({ productId: 'p1', rate: 'abc' }, 2);

    expect(parsed).toEqual({
      ok: false,
      message: 'entry 3 (p1): rate must be a number, got "abc"',
    });
  });

  it('names the missing rate rather than storing undefined', () => {
    expect(parseCommissionEntry({ productId: 'p1' }, 0)).toEqual({
      ok: false,
      message: 'entry 1 (p1): missing rate',
    });
  });

  // An explicit null rate is a different operator mistake from omitting the key,
  // and the message should say which one it was.
  it('distinguishes an explicit null rate from a missing one', () => {
    expect(parseCommissionEntry({ productId: 'p1', rate: null }, 0)).toEqual({
      ok: false,
      message: 'entry 1 (p1): rate must be a number, got null',
    });
  });

  it('rejects a missing productId', () => {
    expect(parseCommissionEntry({ rate: 0.15 }, 0)).toEqual({
      ok: false,
      message: 'entry 1: productId must be a non-empty string, got undefined',
    });
  });

  it('rejects a blank productId', () => {
    expect(parseCommissionEntry({ productId: '   ', rate: 0.15 }, 0)).toEqual({
      ok: false,
      message: 'entry 1: productId must be a non-empty string, got "   "',
    });
  });

  it('rejects a numeric productId', () => {
    expect(parseCommissionEntry({ productId: 123, rate: 0.15 }, 0)).toEqual({
      ok: false,
      message: 'entry 1: productId must be a non-empty string, got 123',
    });
  });

  it('rejects a bare string where an object was expected', () => {
    expect(parseCommissionEntry('p1', 0)).toEqual({
      ok: false,
      message: 'entry 1: expected an object, got "p1"',
    });
  });

  it('rejects null', () => {
    expect(parseCommissionEntry(null, 0)).toEqual({
      ok: false,
      message: 'entry 1: expected an object, got null',
    });
  });

  it('rejects a nested array', () => {
    expect(parseCommissionEntry(['p1', 0.15], 0)).toEqual({
      ok: false,
      message: 'entry 1: expected an object, got an array',
    });
  });
});

describe('parseCommissionArgs', () => {
  it('treats no arguments as a usage request', () => {
    expect(parseCommissionArgs([])).toEqual({ kind: 'usage' });
  });

  it('routes --file to bulk mode', () => {
    expect(parseCommissionArgs(['--file', 'rates.json'])).toEqual({
      kind: 'bulk',
      filePath: 'rates.json',
    });
  });

  it('rejects --file with no path', () => {
    expect(parseCommissionArgs(['--file'])).toEqual({ kind: 'error', message: '--file needs a path' });
  });

  it('rejects --file with a blank path', () => {
    expect(parseCommissionArgs(['--file', '  ']).kind).toBe('error');
  });

  it('parses a single product and rate', () => {
    expect(parseCommissionArgs(['p1', '0.15'])).toEqual({
      kind: 'single',
      productId: 'p1',
      rate: 0.15,
    });
  });

  it('reports a product given with no rate', () => {
    expect(parseCommissionArgs(['p1'])).toEqual({
      kind: 'error',
      message: 'no rate given for p1 (e.g., 0.15 for 15%)',
    });
  });

  // parseFloat('0.15abc') is 0.15, so the shipped script accepted a typo and
  // recorded the part it could read.
  it('refuses a rate with trailing junk instead of keeping the numeric prefix', () => {
    expect(parseCommissionArgs(['p1', '0.15abc'])).toEqual({
      kind: 'error',
      message: 'p1: rate must be a finite number, got "0.15abc"',
    });
  });

  it('refuses an out-of-range rate on the command line', () => {
    expect(parseCommissionArgs(['p1', '15'])).toEqual({
      kind: 'error',
      message: 'p1: rate 15 is out of range — must be between 0 and 1',
    });
  });

  it('refuses an empty rate argument', () => {
    expect(parseCommissionArgs(['p1', '']).kind).toBe('error');
  });

  it('accepts a rate with surrounding whitespace', () => {
    expect(parseCommissionArgs(['p1', ' 0.2 '])).toEqual({
      kind: 'single',
      productId: 'p1',
      rate: 0.2,
    });
  });
});
