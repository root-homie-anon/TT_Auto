import { describe, it, expect } from 'vitest';

import {
  ZOOMPAN_OVERSAMPLE,
  aspectMatchesResolution,
  parseAspectRatio,
  parseResolution,
  resolveGeometry,
} from '../video-geometry.js';

const SHIPPED = { targetResolution: '1080x1920', targetAspectRatio: '9:16' };

describe('parseResolution', () => {
  it('parses the shipped default', () => {
    expect(parseResolution('1080x1920')).toEqual({ width: 1080, height: 1920 });
  });

  it('parses a landscape resolution', () => {
    expect(parseResolution('1920x1080')).toEqual({ width: 1920, height: 1080 });
  });

  it('tolerates surrounding whitespace', () => {
    expect(parseResolution('  1080x1920  ')).toEqual({ width: 1080, height: 1920 });
  });

  it.each(['1080', '1080*1920', '1080x', 'x1920', '1080 x 1920', '', 'huge'])(
    'rejects malformed input %j',
    (value) => {
      expect(() => parseResolution(value)).toThrow(/targetResolution/);
    },
  );

  it('rejects a zero dimension rather than dividing by it downstream', () => {
    expect(() => parseResolution('1080x0')).toThrow(/positive/);
  });

  it('names the offending value in the error so the operator can find it', () => {
    expect(() => parseResolution('nonsense')).toThrow(/"nonsense"/);
  });
});

describe('parseAspectRatio', () => {
  it('parses the shipped default', () => {
    expect(parseAspectRatio('9:16')).toEqual({ horizontal: 9, vertical: 16 });
  });

  it('tolerates surrounding whitespace', () => {
    expect(parseAspectRatio(' 9:16 ')).toEqual({ horizontal: 9, vertical: 16 });
  });

  it.each(['916', '9/16', '9:', ':16', '', '9:16:9'])('rejects malformed input %j', (value) => {
    expect(() => parseAspectRatio(value)).toThrow(/targetAspectRatio/);
  });

  it('rejects a zero side', () => {
    expect(() => parseAspectRatio('9:0')).toThrow(/positive/);
  });
});

describe('aspectMatchesResolution', () => {
  it('accepts the shipped pairing', () => {
    expect(
      aspectMatchesResolution({ width: 1080, height: 1920 }, { horizontal: 9, vertical: 16 }),
    ).toBe(true);
  });

  it('accepts an equivalent ratio at another size', () => {
    expect(
      aspectMatchesResolution({ width: 720, height: 1280 }, { horizontal: 9, vertical: 16 }),
    ).toBe(true);
  });

  it('accepts a reduced form of the same ratio', () => {
    expect(
      aspectMatchesResolution({ width: 1080, height: 1920 }, { horizontal: 18, vertical: 32 }),
    ).toBe(true);
  });

  it('rejects the transposed ratio — the failure this check exists for', () => {
    expect(
      aspectMatchesResolution({ width: 1920, height: 1080 }, { horizontal: 9, vertical: 16 }),
    ).toBe(false);
  });

  it('rejects a merely-similar ratio', () => {
    expect(
      aspectMatchesResolution({ width: 1080, height: 1920 }, { horizontal: 3, vertical: 4 }),
    ).toBe(false);
  });

  it('tolerates a one-pixel rounding drift', () => {
    expect(
      aspectMatchesResolution({ width: 1079, height: 1920 }, { horizontal: 9, vertical: 16 }),
    ).toBe(true);
  });
});

describe('resolveGeometry', () => {
  it('reproduces the resolution the encoder hardcoded before D3c', () => {
    expect(resolveGeometry(SHIPPED).resolution).toBe('1080x1920');
  });

  it('reproduces the pre-scale the encoder hardcoded before D3c', () => {
    // The shipped filter read `scale=1920x3413`. If this ever changes, the
    // encoder is producing something different from what it always has.
    expect(resolveGeometry(SHIPPED).sourceScale).toBe('1920x3413');
  });

  it('carries the parsed dimensions through', () => {
    expect(resolveGeometry(SHIPPED)).toMatchObject({ width: 1080, height: 1920 });
  });

  it('oversamples by the documented factor', () => {
    const geometry = resolveGeometry({ targetResolution: '720x1280', targetAspectRatio: '9:16' });
    expect(geometry.sourceScale).toBe(
      `${Math.floor(720 * ZOOMPAN_OVERSAMPLE)}x${Math.floor(1280 * ZOOMPAN_OVERSAMPLE)}`,
    );
  });

  it('follows a changed resolution — the key is live, not decorative', () => {
    const geometry = resolveGeometry({ targetResolution: '720x1280', targetAspectRatio: '9:16' });
    expect(geometry.resolution).toBe('720x1280');
  });

  it('supports a landscape configuration end to end', () => {
    expect(resolveGeometry({ targetResolution: '1920x1080', targetAspectRatio: '16:9' })).toMatchObject(
      { resolution: '1920x1080', width: 1920, height: 1080 },
    );
  });

  it('refuses a resolution that contradicts the declared aspect ratio', () => {
    expect(() =>
      resolveGeometry({ targetResolution: '1920x1080', targetAspectRatio: '9:16' }),
    ).toThrow(/disagree/);
  });

  it('names both offending values when they disagree', () => {
    expect(() =>
      resolveGeometry({ targetResolution: '1920x1080', targetAspectRatio: '9:16' }),
    ).toThrow(/1920x1080.*9:16/s);
  });

  it('propagates a malformed resolution rather than defaulting', () => {
    expect(() => resolveGeometry({ targetResolution: 'wide', targetAspectRatio: '9:16' })).toThrow(
      /targetResolution/,
    );
  });

  it('propagates a malformed aspect ratio rather than defaulting', () => {
    expect(() =>
      resolveGeometry({ targetResolution: '1080x1920', targetAspectRatio: 'tall' }),
    ).toThrow(/targetAspectRatio/);
  });

  it('normalizes the resolution string it emits', () => {
    expect(resolveGeometry({ targetResolution: ' 1080x1920 ', targetAspectRatio: '9:16' }).resolution).toBe(
      '1080x1920',
    );
  });
});
