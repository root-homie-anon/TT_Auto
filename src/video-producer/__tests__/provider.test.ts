import { describe, it, expect } from 'vitest';
import {
  selectGenerator,
  shouldFallback,
  shouldSampleAlternate,
  type GenerationResult,
  type VideoGenerator,
  type VideoRequest,
} from '../provider.js';

function stubGenerator(name: string): VideoGenerator {
  return {
    name,
    isAvailable: async () => true,
    generate: async (request: VideoRequest): Promise<GenerationResult> => ({
      ok: true,
      producedBy: name,
      // Referenced so the stub honours the interface rather than ignoring input.
      failure: request.images.length === 0 ? { kind: 'rejected' } : undefined,
    }),
  };
}

const SLIDESHOW = stubGenerator('ffmpeg-slideshow');
const KLING = stubGenerator('kling');
const REGISTRY = [SLIDESHOW, KLING];

describe('shouldFallback', () => {
  it('falls back when the provider is unavailable', () => {
    expect(shouldFallback({ kind: 'unavailable' })).toBe(true);
  });

  it('falls back on a timeout', () => {
    expect(shouldFallback({ kind: 'timeout' })).toBe(true);
  });

  it('does not fall back on a rejection, which would publish the refused content', () => {
    expect(shouldFallback({ kind: 'rejected' })).toBe(false);
  });

  it('does not fall back on an unclassified error', () => {
    expect(shouldFallback({ kind: 'error' })).toBe(false);
  });
});

describe('selectGenerator', () => {
  it('resolves the primary slug to its registered generator', () => {
    const selection = selectGenerator(
      { primaryGenerator: 'kling', fallbackGenerator: 'ffmpeg-slideshow' },
      REGISTRY,
    );
    expect(selection.primary).toBe(KLING);
  });

  it('resolves the fallback slug to its registered generator', () => {
    const selection = selectGenerator(
      { primaryGenerator: 'kling', fallbackGenerator: 'ffmpeg-slideshow' },
      REGISTRY,
    );
    expect(selection.fallback).toBe(SLIDESHOW);
  });

  it('reports no fallback when both slugs name the same generator', () => {
    const selection = selectGenerator(
      {
        primaryGenerator: 'ffmpeg-slideshow',
        fallbackGenerator: 'ffmpeg-slideshow',
      },
      REGISTRY,
    );
    expect(selection.fallback).toBeNull();
  });

  it('still resolves the primary when the pair collapses to no fallback', () => {
    const selection = selectGenerator(
      {
        primaryGenerator: 'ffmpeg-slideshow',
        fallbackGenerator: 'ffmpeg-slideshow',
      },
      REGISTRY,
    );
    expect(selection.primary).toBe(SLIDESHOW);
  });

  it('reads an empty fallback slug as no fallback', () => {
    const selection = selectGenerator(
      { primaryGenerator: 'kling', fallbackGenerator: '' },
      REGISTRY,
    );
    expect(selection.fallback).toBeNull();
  });

  it('throws on an unknown primary rather than degrading to the slideshow', () => {
    expect(() =>
      selectGenerator({ primaryGenerator: 'klng', fallbackGenerator: '' }, REGISTRY),
    ).toThrow(/unknown generator "klng"/);
  });

  it('lists the registered names when the primary is unknown', () => {
    expect(() =>
      selectGenerator({ primaryGenerator: 'klng', fallbackGenerator: '' }, REGISTRY),
    ).toThrow(/ffmpeg-slideshow, kling/);
  });

  it('throws on an unknown fallback, which would otherwise read as no fallback', () => {
    expect(() =>
      selectGenerator({ primaryGenerator: 'kling', fallbackGenerator: 'slidshow' }, REGISTRY),
    ).toThrow(/video.fallbackGenerator: unknown generator "slidshow"/);
  });

  it('names the offending config key in the primary error', () => {
    expect(() =>
      selectGenerator({ primaryGenerator: 'nope', fallbackGenerator: '' }, REGISTRY),
    ).toThrow(/video.primaryGenerator/);
  });

  it('reports an empty registry rather than an empty name list', () => {
    expect(() => selectGenerator({ primaryGenerator: 'kling', fallbackGenerator: '' }, [])).toThrow(
      /\(none registered\)/,
    );
  });
});

describe('shouldSampleAlternate', () => {
  it('samples nothing at rate 0', () => {
    expect(shouldSampleAlternate('product-1', 0)).toBe(false);
  });

  it('samples everything at rate 1', () => {
    expect(shouldSampleAlternate('product-1', 1)).toBe(true);
  });

  it('samples everything above rate 1', () => {
    expect(shouldSampleAlternate('product-1', 2)).toBe(true);
  });

  it('samples nothing at a negative rate', () => {
    expect(shouldSampleAlternate('product-1', -0.5)).toBe(false);
  });

  it('samples nothing when the rate is not a number', () => {
    expect(shouldSampleAlternate('product-1', Number.NaN)).toBe(false);
  });

  it('returns the same verdict for the same product, so a retried product keeps its arm', () => {
    const first = shouldSampleAlternate('product-42', 0.5);
    expect(shouldSampleAlternate('product-42', 0.5)).toBe(first);
  });

  it('splits distinct products rather than sending every one to the same arm', () => {
    const ids = Array.from({ length: 200 }, (_, i) => `product-${i}`);
    const sampled = ids.filter((id) => shouldSampleAlternate(id, 0.5)).length;
    expect(sampled).toBeGreaterThan(60);
  });

  it('keeps the split near the requested rate', () => {
    const ids = Array.from({ length: 200 }, (_, i) => `product-${i}`);
    const sampled = ids.filter((id) => shouldSampleAlternate(id, 0.5)).length;
    expect(sampled).toBeLessThan(140);
  });

  it('samples a subset of what a higher rate samples', () => {
    const ids = Array.from({ length: 200 }, (_, i) => `product-${i}`);
    const atLow = ids.filter((id) => shouldSampleAlternate(id, 0.2));
    expect(atLow.every((id) => shouldSampleAlternate(id, 0.8))).toBe(true);
  });

  it('gives an empty product id a stable verdict instead of throwing', () => {
    expect(shouldSampleAlternate('', 0.5)).toBe(shouldSampleAlternate('', 0.5));
  });
});
