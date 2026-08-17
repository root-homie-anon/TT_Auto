import { describe, it, expect } from 'vitest';
import {
  SLIDESHOW_GENERATOR_NAME,
  classifyAssemblyFailure,
  createSlideshowGenerator,
  toAssemblyInput,
  type SlideshowDependencies,
} from '../slideshow-generator.js';
import { selectGenerator, shouldFallback } from '../provider.js';
import type { AssemblyInput, AssemblyOutcome } from '../assembler.js';
import type { VideoGenerator, VideoRequest } from '../provider.js';

/**
 * A plain ffmpeg failure. Stands in for the bare `false` the assembler used to
 * return, so the tests written against that contract keep testing what they
 * were written to test.
 */
const FAILED: AssemblyOutcome = { ok: false, reason: 'ffmpeg-failed' };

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

/** Records what the adapter passed through, so the seam is observable. */
function recordingDeps(
  overrides: Partial<SlideshowDependencies> = {},
): SlideshowDependencies & { calls: AssemblyInput[] } {
  const calls: AssemblyInput[] = [];
  return {
    calls,
    assemble: async (input: AssemblyInput) => {
      calls.push(input);
      return { ok: true };
    },
    check: async () => true,
    ...overrides,
  };
}

describe('toAssemblyInput', () => {
  it('drops productId', () => {
    expect('productId' in toAssemblyInput(REQUEST)).toBe(false);
  });

  it('carries every assembly field through unchanged', () => {
    const { productId: _productId, ...expected } = REQUEST;
    expect(toAssemblyInput(REQUEST)).toEqual(expected);
  });

  it('preserves a null voiceover rather than coercing it', () => {
    expect(toAssemblyInput({ ...REQUEST, voiceoverPath: null }).voiceoverPath).toBeNull();
  });

  it('passes the overlays array through', () => {
    expect(toAssemblyInput(REQUEST).overlays).toEqual(REQUEST.overlays);
  });
});

describe('createSlideshowGenerator', () => {
  it('registers under the slug config.json already names', () => {
    expect(createSlideshowGenerator(recordingDeps()).name).toBe('ffmpeg-slideshow');
  });

  it('exports that slug as a constant', () => {
    expect(SLIDESHOW_GENERATOR_NAME).toBe('ffmpeg-slideshow');
  });
});

describe('isAvailable', () => {
  it('is available when ffmpeg checks out', async () => {
    const generator = createSlideshowGenerator(recordingDeps({ check: async () => true }));
    expect(await generator.isAvailable()).toBe(true);
  });

  it('is unavailable when ffmpeg is missing', async () => {
    const generator = createSlideshowGenerator(recordingDeps({ check: async () => false }));
    expect(await generator.isAvailable()).toBe(false);
  });

  it('does not assemble anything while checking availability', async () => {
    const deps = recordingDeps();
    await createSlideshowGenerator(deps).isAvailable();
    expect(deps.calls).toHaveLength(0);
  });
});

describe('generate', () => {
  it('reports success when the assembler succeeds', async () => {
    const generator = createSlideshowGenerator(recordingDeps({ assemble: async () => ({ ok: true }) }));
    expect((await generator.generate(REQUEST)).ok).toBe(true);
  });

  it('attributes a successful render to the slideshow', async () => {
    const generator = createSlideshowGenerator(recordingDeps({ assemble: async () => ({ ok: true }) }));
    expect((await generator.generate(REQUEST)).producedBy).toBe('ffmpeg-slideshow');
  });

  it('sets no failure on success', async () => {
    const generator = createSlideshowGenerator(recordingDeps({ assemble: async () => ({ ok: true }) }));
    expect((await generator.generate(REQUEST)).failure).toBeUndefined();
  });

  it('reports failure when the assembler fails', async () => {
    const generator = createSlideshowGenerator(recordingDeps({ assemble: async () => FAILED }));
    expect((await generator.generate(REQUEST)).ok).toBe(false);
  });

  it('classifies a failed assembly as error, not unavailable or timeout', async () => {
    const generator = createSlideshowGenerator(recordingDeps({ assemble: async () => FAILED }));
    expect((await generator.generate(REQUEST)).failure).toEqual({ kind: 'error' });
  });

  it('attributes a failed render to the slideshow too', async () => {
    const generator = createSlideshowGenerator(recordingDeps({ assemble: async () => FAILED }));
    expect((await generator.generate(REQUEST)).producedBy).toBe('ffmpeg-slideshow');
  });

  it('hands the assembler the request minus productId', async () => {
    const deps = recordingDeps();
    await createSlideshowGenerator(deps).generate(REQUEST);
    const { productId: _productId, ...expected } = REQUEST;
    expect(deps.calls[0]).toEqual(expected);
  });

  it('calls the assembler exactly once', async () => {
    const deps = recordingDeps();
    await createSlideshowGenerator(deps).generate(REQUEST);
    expect(deps.calls).toHaveLength(1);
  });

  it('does not re-check ffmpeg per render — availability is batch-level', async () => {
    let checks = 0;
    const generator = createSlideshowGenerator(
      recordingDeps({
        check: async () => {
          checks += 1;
          return true;
        },
      }),
    );
    await generator.generate(REQUEST);
    expect(checks).toBe(0);
  });

  it('propagates an assembler throw rather than swallowing it into a result', async () => {
    const generator = createSlideshowGenerator(
      recordingDeps({
        assemble: async () => {
          throw new Error('ffmpeg exploded');
        },
      }),
    );
    await expect(generator.generate(REQUEST)).rejects.toThrow('ffmpeg exploded');
  });
});

describe('the failure classification is the one that does not fall back', () => {
  it('a failed slideshow does not trigger fallback', async () => {
    const generator = createSlideshowGenerator(recordingDeps({ assemble: async () => FAILED }));
    const result = await generator.generate(REQUEST);
    expect(shouldFallback(result.failure!)).toBe(false);
  });
});

/**
 * D3b classified every failure as `error` because the assembler could not say
 * which one it was. It can now, so these pin each reason to the kind it earns
 * and, below, to the fallback decision that kind drives.
 */
describe('classifyAssemblyFailure', () => {
  it.each([
    ['ffmpeg-missing', 'unavailable'],
    ['ffmpeg-timeout', 'timeout'],
    ['no-images', 'rejected'],
    ['images-missing', 'rejected'],
    ['ffmpeg-failed', 'error'],
    ['output-missing', 'error'],
    ['output-empty', 'error'],
  ] as const)('maps %s to %s', (reason, kind) => {
    expect(classifyAssemblyFailure(reason)).toEqual({ kind });
  });

  it.each(['ffmpeg-missing', 'ffmpeg-timeout'] as const)('falls back on %s', (reason) => {
    expect(shouldFallback(classifyAssemblyFailure(reason))).toBe(true);
  });

  it.each([
    'no-images',
    'images-missing',
    'ffmpeg-failed',
    'output-missing',
    'output-empty',
  ] as const)('does not fall back on %s', (reason) => {
    expect(shouldFallback(classifyAssemblyFailure(reason))).toBe(false);
  });
});

describe('generate — per-reason classification', () => {
  it('reports a missing binary as unavailable, so the batch can fall back', async () => {
    const generator = createSlideshowGenerator(
      recordingDeps({ assemble: async () => ({ ok: false, reason: 'ffmpeg-missing' }) }),
    );
    expect((await generator.generate(REQUEST)).failure).toEqual({ kind: 'unavailable' });
  });

  it('reports a killed encode as a timeout rather than the old blanket error', async () => {
    const generator = createSlideshowGenerator(
      recordingDeps({ assemble: async () => ({ ok: false, reason: 'ffmpeg-timeout' }) }),
    );
    expect((await generator.generate(REQUEST)).failure).toEqual({ kind: 'timeout' });
  });

  it('reports an unusable input as rejected, which no second generator would fix', async () => {
    const generator = createSlideshowGenerator(
      recordingDeps({ assemble: async () => ({ ok: false, reason: 'no-images' }) }),
    );
    expect((await generator.generate(REQUEST)).failure).toEqual({ kind: 'rejected' });
  });

  it('still attributes a reclassified failure to the slideshow', async () => {
    const generator = createSlideshowGenerator(
      recordingDeps({ assemble: async () => ({ ok: false, reason: 'ffmpeg-timeout' }) }),
    );
    expect((await generator.generate(REQUEST)).producedBy).toBe('ffmpeg-slideshow');
  });
});

describe('registry integration', () => {
  it('resolves as the configured fallback generator', () => {
    const slideshow = createSlideshowGenerator(recordingDeps());
    const kling: VideoGenerator = {
      name: 'kling',
      isAvailable: async () => false,
      generate: async () => ({
        ok: false,
        producedBy: 'kling',
        failure: { kind: 'unavailable' },
      }),
    };
    const selection = selectGenerator(
      { primaryGenerator: 'kling', fallbackGenerator: 'ffmpeg-slideshow' },
      [kling, slideshow],
    );
    expect(selection.fallback).toBe(slideshow);
  });

  it('resolves as the primary when it is the only generator configured', () => {
    const slideshow = createSlideshowGenerator(recordingDeps());
    const selection = selectGenerator(
      { primaryGenerator: 'ffmpeg-slideshow', fallbackGenerator: 'ffmpeg-slideshow' },
      [slideshow],
    );
    expect([selection.primary, selection.fallback]).toEqual([slideshow, null]);
  });
});
