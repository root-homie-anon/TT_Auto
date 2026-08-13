import { describe, it, expect } from 'vitest';
import {
  DEFAULT_AB_SAMPLE_RATE,
  alternateRequest,
  planAlternate,
  withAltSuffix,
} from '../ab-sampling.js';
import { shouldSampleAlternate, type GeneratorSelection, type VideoGenerator, type VideoRequest } from '../provider.js';

const REQUEST: VideoRequest = {
  productId: 'shop-1234',
  images: ['/assets/a.jpg', '/assets/b.jpg'],
  voiceoverPath: '/assets/vo.mp3',
  hookText: 'Your knees will thank you',
  hookDisplaySeconds: 2,
  overlays: [{ text: 'Day 14', startSecond: 3, endSecond: 5 }],
  outputPath: '/out/shop-1234-final.mp4',
  thumbnailPath: '/out/shop-1234-thumb.jpg',
  totalDuration: 24,
};

function generator(name: string): VideoGenerator {
  return {
    name,
    isAvailable: async () => true,
    generate: async () => ({ ok: true, producedBy: name }),
  };
}

const PRIMARY = generator('kling');
const ALTERNATE = generator('ffmpeg-slideshow');

const PAIR: GeneratorSelection = { primary: PRIMARY, fallback: ALTERNATE };
const SOLO: GeneratorSelection = { primary: PRIMARY, fallback: null };

/** A productId the hash puts inside a 50% split, and one it puts outside. */
const SAMPLED = firstIdMatching((id) => shouldSampleAlternate(id, 0.5));
const NOT_SAMPLED = firstIdMatching((id) => !shouldSampleAlternate(id, 0.5));

function firstIdMatching(predicate: (id: string) => boolean): string {
  for (let i = 0; i < 500; i += 1) {
    const id = `shop-${i}`;
    if (predicate(id)) return id;
  }
  throw new Error('no product id matched — the hash split is broken');
}

describe('DEFAULT_AB_SAMPLE_RATE', () => {
  it('is off, because sampling doubles generation cost', () => {
    expect(DEFAULT_AB_SAMPLE_RATE).toBe(0);
  });
});

describe('planAlternate', () => {
  it('runs the fallback as the alternate arm for a sampled product', () => {
    const plan = planAlternate(PAIR, SAMPLED, 1, 'kling');
    expect(plan).toEqual({ run: true, generator: ALTERNATE });
  });

  it('skips when the rate is zero', () => {
    expect(planAlternate(PAIR, SAMPLED, 0, 'kling')).toEqual({
      run: false,
      reason: 'sampling-off',
    });
  });

  it('skips when the rate is negative', () => {
    expect(planAlternate(PAIR, SAMPLED, -1, 'kling').run).toBe(false);
  });

  it('reports sampling-off rather than not-sampled for a NaN rate', () => {
    expect(planAlternate(PAIR, SAMPLED, Number.NaN, 'kling')).toEqual({
      run: false,
      reason: 'sampling-off',
    });
  });

  it('skips a product the split did not select', () => {
    expect(planAlternate(PAIR, NOT_SAMPLED, 0.5, 'kling')).toEqual({
      run: false,
      reason: 'not-sampled',
    });
  });

  it('runs a product the split did select', () => {
    expect(planAlternate(PAIR, SAMPLED, 0.5, 'kling').run).toBe(true);
  });

  it('names the config, not the split, when no alternate is registered', () => {
    expect(planAlternate(SOLO, SAMPLED, 1, 'kling')).toEqual({
      run: false,
      reason: 'no-alternate-generator',
    });
  });

  it('skips when the fallback already produced the file', () => {
    expect(planAlternate(PAIR, SAMPLED, 1, 'ffmpeg-slideshow')).toEqual({
      run: false,
      reason: 'primary-fell-back',
    });
  });

  it('is deterministic across repeated calls for the same product', () => {
    const first = planAlternate(PAIR, SAMPLED, 0.5, 'kling');
    const second = planAlternate(PAIR, SAMPLED, 0.5, 'kling');
    expect(first.run).toBe(second.run);
  });

  it('samples every product at a rate of 1', () => {
    const ids = ['shop-a', 'shop-b', 'shop-c', 'shop-d'];
    expect(ids.every((id) => planAlternate(PAIR, id, 1, 'kling').run)).toBe(true);
  });

  it('samples no product at a rate of 0', () => {
    const ids = ['shop-a', 'shop-b', 'shop-c', 'shop-d'];
    expect(ids.some((id) => planAlternate(PAIR, id, 0, 'kling').run)).toBe(false);
  });

  it('checks the rate before the registry, so an off rate never blames config', () => {
    expect(planAlternate(SOLO, SAMPLED, 0, 'kling')).toEqual({
      run: false,
      reason: 'sampling-off',
    });
  });
});

describe('withAltSuffix', () => {
  it('inserts .alt before the extension', () => {
    expect(withAltSuffix('/out/shop-1234-final.mp4')).toBe('/out/shop-1234-final.alt.mp4');
  });

  it('never produces a doubled extension', () => {
    expect(withAltSuffix('/out/a.mp4').endsWith('.mp4.alt.mp4')).toBe(false);
  });

  it('works on the thumbnail extension too', () => {
    expect(withAltSuffix('/out/shop-1234-thumb.jpg')).toBe('/out/shop-1234-thumb.alt.jpg');
  });

  it('appends when the file has no extension', () => {
    expect(withAltSuffix('/out/shop-1234')).toBe('/out/shop-1234.alt');
  });

  it('ignores dots in parent directories', () => {
    expect(withAltSuffix('/out/v1.2/final')).toBe('/out/v1.2/final.alt');
  });

  it('does not mistake a dotfile for an extension', () => {
    expect(withAltSuffix('/out/.hidden')).toBe('/out/.hidden.alt');
  });

  it('keeps only the last extension when the name has several dots', () => {
    expect(withAltSuffix('/out/shop.1234.final.mp4')).toBe('/out/shop.1234.final.alt.mp4');
  });

  it('never collides with the path it came from', () => {
    expect(withAltSuffix(REQUEST.outputPath)).not.toBe(REQUEST.outputPath);
  });
});

describe('alternateRequest', () => {
  it('redirects the video output', () => {
    expect(alternateRequest(REQUEST).outputPath).toBe('/out/shop-1234-final.alt.mp4');
  });

  it('redirects the thumbnail so the shipping arm keeps its own', () => {
    expect(alternateRequest(REQUEST).thumbnailPath).toBe('/out/shop-1234-thumb.alt.jpg');
  });

  it('leaves the primary request untouched', () => {
    alternateRequest(REQUEST);
    expect(REQUEST.outputPath).toBe('/out/shop-1234-final.mp4');
  });

  it('carries every other field through unchanged', () => {
    const { outputPath: _o, thumbnailPath: _t, ...rest } = REQUEST;
    const { outputPath: _ao, thumbnailPath: _at, ...altRest } = alternateRequest(REQUEST);
    expect(altRest).toEqual(rest);
  });

  it('gives the two arms different video paths', () => {
    expect(alternateRequest(REQUEST).outputPath).not.toBe(REQUEST.outputPath);
  });

  it('gives the two arms different thumbnail paths', () => {
    expect(alternateRequest(REQUEST).thumbnailPath).not.toBe(REQUEST.thumbnailPath);
  });
});
