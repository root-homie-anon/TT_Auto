import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type {
  QueuedProduct,
  AssetManifest,
  ProductScript,
  VideoFormat,
} from '../../shared/types.js';

// ---------------------------------------------------------------------------
// Boundary mocks — config (project root), state persistence, the two
// separately-tested I/O collaborators (tts.generateVoiceover +
// assembler.assembleVideo/checkFfmpeg), and the three fs entry points the
// module reads/writes through. The pure control flow of produceVideo /
// produceAllVideos (the validateInputs gate, the voiceover-required branch,
// the fail-record attempt increment) is exercised REAL.
// ---------------------------------------------------------------------------

const {
  mockGetProjectRoot,
  mockLoadConfig,
  mockReadProductQueue,
  mockWriteProductQueue,
  mockAppendError,
  mockGenerateVoiceover,
  mockAssembleVideo,
  mockCheckFfmpeg,
  mockReadFileSync,
  mockExistsSync,
  mockMkdirSync,
} = vi.hoisted(() => ({
  mockGetProjectRoot: vi.fn(() => '/tmp/tt-auto-test'),
  // The slideshow is both primary and fallback-less by default, so every
  // pre-D3c test keeps routing to the mocked assembler exactly as before.
  mockLoadConfig: vi.fn(() => ({
    video: {
      primaryGenerator: 'ffmpeg-slideshow',
      fallbackGenerator: '',
      // Sampling off by default (D3d), so every pre-D3d test runs one arm.
      abSampleRate: 0,
      targetResolution: '1080x1920',
      targetAspectRatio: '9:16',
      fontPath: '/font.ttf',
    },
  })),
  mockReadProductQueue: vi.fn(),
  mockWriteProductQueue: vi.fn(),
  mockAppendError: vi.fn(),
  mockGenerateVoiceover: vi.fn(),
  mockAssembleVideo: vi.fn(),
  mockCheckFfmpeg: vi.fn(),
  mockReadFileSync: vi.fn(),
  mockExistsSync: vi.fn(),
  mockMkdirSync: vi.fn(),
}));

vi.mock('../../shared/config.js', () => ({
  getProjectRoot: mockGetProjectRoot,
  loadConfig: mockLoadConfig,
}));

vi.mock('../../shared/state.js', () => ({
  readProductQueue: mockReadProductQueue,
  writeProductQueue: mockWriteProductQueue,
  appendError: mockAppendError,
}));

vi.mock('../tts.js', () => ({
  generateVoiceover: mockGenerateVoiceover,
}));

vi.mock('../assembler.js', () => ({
  assembleVideo: mockAssembleVideo,
  checkFfmpeg: mockCheckFfmpeg,
}));

// Mock only the three fs entry points the module touches; keep the rest real.
vi.mock('fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('fs')>();
  return {
    ...actual,
    readFileSync: mockReadFileSync,
    existsSync: mockExistsSync,
    mkdirSync: mockMkdirSync,
  };
});

import {
  produceVideo,
  produceAllVideos,
  buildGeneratorRegistry,
  resolveGeneratorSelection,
} from '../index.js';
import { createSlideshowGenerator } from '../slideshow-generator.js';
import { isGenerationMethod } from '../../shared/types.js';
import type {
  GeneratorSelection,
  VideoFailure,
  VideoGenerator,
  VideoRequest,
} from '../provider.js';

// ---------------------------------------------------------------------------
// Factories
// ---------------------------------------------------------------------------

function makeProduct(overrides: Partial<QueuedProduct> = {}): QueuedProduct {
  return {
    id: 'q-1',
    productName: 'Sleep Support Melatonin',
    productUrl: 'https://tiktokshop.com/product/sleep-1',
    tiktokShopId: 'shop-1',
    category: 'sleep-wellness',
    commissionRate: null,
    shopPerformanceScore: 95,
    score: 80,
    scoreBreakdown: { salesVelocity: 70, shopPerformance: 95, videoEngagement: 0, assetAvailability: 50 },
    researchedAt: '2026-07-01T00:00:00.000Z',
    status: 'script_ready',
    soldCount: 5000,
    price: '$9.99',
    rating: 4.8,
    reviewCount: 150,
    sellerName: 'HealthShop',
    imageUrl: 'https://img/existing.jpg',
    ...overrides,
  };
}

function makeManifest(overrides: Partial<AssetManifest> = {}): AssetManifest {
  return {
    productId: 'shop-1',
    productName: 'Sleep Support Melatonin',
    productUrl: 'https://tiktokshop.com/product/sleep-1',
    sellerName: 'HealthShop',
    price: '$9.99',
    commissionRate: null,
    description: 'A sleep supplement',
    keyBenefits: ['sleep'],
    ingredientsOrSpecs: [],
    topReviews: [],
    images: ['/tmp/img0.jpg', '/tmp/img1.jpg', '/tmp/img2.jpg'],
    hasVideo: false,
    videoPath: '',
    assetQualityScore: 80,
    collectedAt: '2026-07-01T00:00:00.000Z',
    ...overrides,
  };
}

function makeScript(overrides: Partial<ProductScript> = {}): ProductScript {
  return {
    productId: 'shop-1',
    format: 'voiceover' as VideoFormat,
    durationTargetSeconds: 20,
    hook: { text: 'You are not sleeping enough', displaySeconds: 2 },
    voiceover: 'Here is why melatonin helps you sleep.',
    overlays: [{ text: 'Sleep better', startSecond: 0, endSecond: 3 }],
    caption: 'caption',
    hashtags: ['#sleep'],
    writtenAt: '2026-07-01T00:00:00.000Z',
    ...overrides,
  };
}

/** The queue array from the most recent writeProductQueue(...) call. */
function lastWrittenQueue(): QueuedProduct[] {
  const call = mockWriteProductQueue.mock.calls.at(-1);
  if (!call) throw new Error('writeProductQueue was never called');
  return call[0] as QueuedProduct[];
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  mockGetProjectRoot.mockReturnValue('/tmp/tt-auto-test');
  mockExistsSync.mockReturnValue(true); // dirs + images + meta/script all present by default
  mockGenerateVoiceover.mockResolvedValue(true);
  mockAssembleVideo.mockResolvedValue({ ok: true });
  mockCheckFfmpeg.mockResolvedValue(true);
  // Path-aware loader: meta.json → manifest, script.json → script.
  mockReadFileSync.mockImplementation((p: unknown) => {
    const s = String(p);
    if (s.endsWith('meta.json')) return JSON.stringify(makeManifest());
    if (s.endsWith('script.json')) return JSON.stringify(makeScript());
    return '';
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

// ---------------------------------------------------------------------------
// produceVideo — the single-product pipeline
// ---------------------------------------------------------------------------

describe('produceVideo — happy path', () => {
  it('returns a VideoResult keyed to the product tiktokShopId', async () => {
    const result = await produceVideo(makeProduct(), makeScript(), makeManifest());
    expect(result?.productId).toBe('shop-1');
  });

  it('tags the result with the ffmpeg-slideshow generation method', async () => {
    const result = await produceVideo(makeProduct(), makeScript(), makeManifest());
    expect(result?.generationMethod).toBe('ffmpeg-slideshow');
  });

  it('carries the script format onto the result', async () => {
    const result = await produceVideo(makeProduct(), makeScript({ format: 'demo' }), makeManifest());
    expect(result?.format).toBe('demo');
  });

  it('generates a voiceover before assembling when the script has VO text', async () => {
    await produceVideo(makeProduct(), makeScript(), makeManifest());
    expect(mockGenerateVoiceover).toHaveBeenCalledTimes(1);
    expect(mockAssembleVideo).toHaveBeenCalledTimes(1);
  });
});

describe('produceVideo — voiceover branches', () => {
  it('skips TTS entirely when the script voiceover is empty', async () => {
    const result = await produceVideo(makeProduct(), makeScript({ voiceover: '' }), makeManifest());
    expect(mockGenerateVoiceover).not.toHaveBeenCalled();
    expect(result).not.toBeNull();
  });

  it('returns null and logs when TTS fails for a voiceover-required format', async () => {
    mockGenerateVoiceover.mockResolvedValue(false);
    const result = await produceVideo(makeProduct(), makeScript({ format: 'voiceover' }), makeManifest());
    expect(result).toBeNull();
    expect(mockAssembleVideo).not.toHaveBeenCalled();
    expect(mockAppendError).toHaveBeenCalledWith(
      expect.objectContaining({ agent: 'video-producer', productId: 'shop-1' }),
    );
  });

  it('proceeds without voiceover when TTS fails for a format that allows it', async () => {
    mockGenerateVoiceover.mockResolvedValue(false);
    const result = await produceVideo(makeProduct(), makeScript({ format: 'demo' }), makeManifest());
    expect(result).not.toBeNull();
    const assembleArg = mockAssembleVideo.mock.calls[0]![0] as { voiceoverPath: string | null };
    expect(assembleArg.voiceoverPath).toBeNull();
  });
});

describe('produceVideo — assembly failure', () => {
  it('returns null and logs a video-assembly error when assembly fails', async () => {
    mockAssembleVideo.mockResolvedValue({ ok: false, reason: 'ffmpeg-failed' });
    const result = await produceVideo(makeProduct(), makeScript(), makeManifest());
    expect(result).toBeNull();
    expect(mockAppendError).toHaveBeenCalledWith(
      expect.objectContaining({ message: 'Video assembly failed', productId: 'shop-1' }),
    );
  });
});

// ---------------------------------------------------------------------------
// produceAllVideos — queue orchestration
// ---------------------------------------------------------------------------

describe('produceAllVideos — preconditions', () => {
  it('returns 0 and logs when the only generator is unavailable, without reading the queue', async () => {
    mockCheckFfmpeg.mockResolvedValue(false);
    const produced = await produceAllVideos();
    expect(produced).toBe(0);
    expect(mockReadProductQueue).not.toHaveBeenCalled();
    expect(mockAppendError).toHaveBeenCalledWith(
      expect.objectContaining({
        message:
          'No video generator available: ffmpeg-slideshow is not available and no fallback is configured',
      }),
    );
  });

  it('returns 0 when no products are script_ready', async () => {
    mockReadProductQueue.mockReturnValue([makeProduct({ status: 'assets_ready' })]);
    const produced = await produceAllVideos();
    expect(produced).toBe(0);
    expect(mockAssembleVideo).not.toHaveBeenCalled();
  });
});

describe('produceAllVideos — missing input files', () => {
  it('marks the product video_failed and logs when the manifest file is absent', async () => {
    mockExistsSync.mockImplementation((p: unknown) => !String(p).endsWith('meta.json'));
    mockReadProductQueue.mockReturnValue([makeProduct()]);
    await produceAllVideos();
    expect(lastWrittenQueue()[0]?.status).toBe('video_failed');
    expect(mockAppendError).toHaveBeenCalledWith(
      expect.objectContaining({ message: expect.stringContaining('Missing manifest') }),
    );
  });

  it('marks the product video_failed when the script file is absent', async () => {
    mockExistsSync.mockImplementation((p: unknown) => !String(p).endsWith('script.json'));
    mockReadProductQueue.mockReturnValue([makeProduct()]);
    await produceAllVideos();
    expect(mockAppendError).toHaveBeenCalledWith(
      expect.objectContaining({ message: expect.stringContaining('Missing script') }),
    );
  });

  it('does not write the queue when the product vanished from the re-read queue', async () => {
    mockExistsSync.mockImplementation((p: unknown) => !String(p).endsWith('meta.json'));
    mockReadProductQueue.mockReturnValueOnce([makeProduct()]).mockReturnValue([]);
    await produceAllVideos();
    expect(mockWriteProductQueue).not.toHaveBeenCalled();
  });
});

describe('produceAllVideos — input validation gate', () => {
  it('marks video_failed with a validation message when fewer than 2 images exist on disk', async () => {
    // meta/script present, but no image path exists → validateInputs fails.
    mockExistsSync.mockImplementation((p: unknown) => {
      const s = String(p);
      return s.endsWith('meta.json') || s.endsWith('script.json') || !s.startsWith('/tmp/img');
    });
    mockReadProductQueue.mockReturnValue([makeProduct()]);
    await produceAllVideos();
    expect(lastWrittenQueue()[0]?.status).toBe('video_failed');
    expect(mockAppendError).toHaveBeenCalledWith(
      expect.objectContaining({ message: expect.stringContaining('Input validation failed') }),
    );
    expect(mockAssembleVideo).not.toHaveBeenCalled();
  });
});

describe('produceAllVideos — production outcomes', () => {
  it('marks the product video_ready and returns the produced count on success', async () => {
    mockReadProductQueue.mockReturnValue([makeProduct()]);
    const produced = await produceAllVideos();
    expect(produced).toBe(1);
    expect(lastWrittenQueue()[0]?.status).toBe('video_ready');
  });

  it('marks video_failed with an incremented attempt when production fails', async () => {
    mockAssembleVideo.mockResolvedValue({ ok: false, reason: 'ffmpeg-failed' });
    mockReadProductQueue.mockReturnValue([
      makeProduct({
        failHistory: [
          { status: 'video_failed', error: 'prior', timestamp: '2026-07-06T00:00:00.000Z', attempt: 1 },
        ],
      }),
    ]);
    const produced = await produceAllVideos();
    expect(produced).toBe(0);
    const failed = lastWrittenQueue()[0]!;
    expect(failed.status).toBe('video_failed');
    expect(failed.failHistory?.at(-1)?.attempt).toBe(2);
  });
});

// ---------------------------------------------------------------------------
// D3c — provider selection and the single-hop fallback
// ---------------------------------------------------------------------------

function fakeGenerator(
  name: string,
  outcome: { ok: true } | { ok: false; kind: VideoFailure['kind'] },
  available = true,
): VideoGenerator {
  return {
    name,
    isAvailable: async () => available,
    generate: async () =>
      outcome.ok
        ? { ok: true, producedBy: name }
        : { ok: false, producedBy: name, failure: { kind: outcome.kind } },
  };
}

const selectionOf = (
  primary: VideoGenerator,
  fallback: VideoGenerator | null = null,
): GeneratorSelection => ({ primary, fallback });

describe('buildGeneratorRegistry', () => {
  it('registers the slideshow', () => {
    expect(buildGeneratorRegistry().map((g) => g.name)).toEqual(['ffmpeg-slideshow']);
  });

  it('registers only slugs the manifest can record', () => {
    for (const generator of buildGeneratorRegistry()) {
      expect(isGenerationMethod(generator.name)).toBe(true);
    }
  });
});

describe('resolveGeneratorSelection', () => {
  it('resolves the configured primary out of the registry', () => {
    expect(resolveGeneratorSelection().primary.name).toBe('ffmpeg-slideshow');
  });

  it('reports no fallback when the config names none', () => {
    expect(resolveGeneratorSelection().fallback).toBeNull();
  });

  it('throws on a configured slug that is not registered', () => {
    mockLoadConfig.mockReturnValueOnce({
      video: {
        primaryGenerator: 'kling',
        fallbackGenerator: '',
        abSampleRate: 0,
        targetResolution: '1080x1920',
        targetAspectRatio: '9:16',
        fontPath: '/font.ttf',
      },
    });
    expect(() => resolveGeneratorSelection()).toThrow(/unknown generator "kling"/);
  });
});

describe('produceVideo — provider routing', () => {
  it('records the generator that produced the file', async () => {
    const result = await produceVideo(
      makeProduct(),
      makeScript(),
      makeManifest(),
      selectionOf(fakeGenerator('kling', { ok: true })),
    );
    expect(result?.generationMethod).toBe('kling');
  });

  it('hands the generator the product id alongside the assembly input', async () => {
    const generate = vi.fn(async () => ({ ok: true, producedBy: 'kling' }));
    await produceVideo(makeProduct(), makeScript(), makeManifest(), {
      primary: { name: 'kling', isAvailable: async () => true, generate },
      fallback: null,
    });
    expect(generate).toHaveBeenCalledWith(
      expect.objectContaining({ productId: 'shop-1', totalDuration: 20 }),
    );
  });

  it('falls back on an unavailable primary and records the fallback', async () => {
    const result = await produceVideo(
      makeProduct(),
      makeScript(),
      makeManifest(),
      selectionOf(
        fakeGenerator('kling', { ok: false, kind: 'unavailable' }),
        fakeGenerator('ffmpeg-slideshow', { ok: true }),
      ),
    );
    expect(result?.generationMethod).toBe('ffmpeg-slideshow');
  });

  it('falls back on a timeout', async () => {
    const result = await produceVideo(
      makeProduct(),
      makeScript(),
      makeManifest(),
      selectionOf(
        fakeGenerator('kling', { ok: false, kind: 'timeout' }),
        fakeGenerator('ffmpeg-slideshow', { ok: true }),
      ),
    );
    expect(result?.generationMethod).toBe('ffmpeg-slideshow');
  });

  // The three above drive fake generators, so they prove the dispatcher honours
  // a failure kind. These two drive the REAL slideshow over the mocked
  // assembler, proving it now emits kinds the dispatcher can act on — which is
  // the whole point of widening the assembler's return type. Before that, every
  // one of these ended as `error` and no fallback ran.
  it('hands a timed-out slideshow encode to the fallback', async () => {
    mockAssembleVideo.mockResolvedValue({ ok: false, reason: 'ffmpeg-timeout' });
    const result = await produceVideo(
      makeProduct(),
      makeScript(),
      makeManifest(),
      selectionOf(createSlideshowGenerator(), fakeGenerator('kling', { ok: true })),
    );
    expect(result?.generationMethod).toBe('kling');
  });

  it('does not hand a plainly failed slideshow encode to the fallback', async () => {
    mockAssembleVideo.mockResolvedValue({ ok: false, reason: 'ffmpeg-failed' });
    const fallback = fakeGenerator('kling', { ok: true });
    const spy = vi.spyOn(fallback, 'generate');
    await produceVideo(
      makeProduct(),
      makeScript(),
      makeManifest(),
      selectionOf(createSlideshowGenerator(), fallback),
    );
    expect(spy).not.toHaveBeenCalled();
  });

  it('does NOT fall back on a rejection — that would publish what was refused', async () => {
    const fallback = fakeGenerator('ffmpeg-slideshow', { ok: true });
    const spy = vi.spyOn(fallback, 'generate');
    const result = await produceVideo(
      makeProduct(),
      makeScript(),
      makeManifest(),
      selectionOf(fakeGenerator('kling', { ok: false, kind: 'rejected' }), fallback),
    );
    expect(result).toBeNull();
    expect(spy).not.toHaveBeenCalled();
  });

  it('does NOT fall back on an error — the output path may be half written', async () => {
    const fallback = fakeGenerator('ffmpeg-slideshow', { ok: true });
    const spy = vi.spyOn(fallback, 'generate');
    const result = await produceVideo(
      makeProduct(),
      makeScript(),
      makeManifest(),
      selectionOf(fakeGenerator('kling', { ok: false, kind: 'error' }), fallback),
    );
    expect(result).toBeNull();
    expect(spy).not.toHaveBeenCalled();
  });

  it('returns null when a fallback-eligible failure has no fallback configured', async () => {
    const result = await produceVideo(
      makeProduct(),
      makeScript(),
      makeManifest(),
      selectionOf(fakeGenerator('kling', { ok: false, kind: 'unavailable' })),
    );
    expect(result).toBeNull();
  });

  it('stops after one hop — a failing fallback is not retried', async () => {
    const fallback = fakeGenerator('ffmpeg-slideshow', { ok: false, kind: 'unavailable' });
    const spy = vi.spyOn(fallback, 'generate');
    const result = await produceVideo(
      makeProduct(),
      makeScript(),
      makeManifest(),
      selectionOf(fakeGenerator('kling', { ok: false, kind: 'unavailable' }), fallback),
    );
    expect(result).toBeNull();
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('logs the failed production once the fallback is exhausted', async () => {
    await produceVideo(
      makeProduct(),
      makeScript(),
      makeManifest(),
      selectionOf(fakeGenerator('kling', { ok: false, kind: 'rejected' })),
    );
    expect(mockAppendError).toHaveBeenCalledWith(
      expect.objectContaining({ message: 'Video assembly failed', productId: 'shop-1' }),
    );
  });
});

describe('produceAllVideos — generator availability', () => {
  it('produces through the default selection, still reaching the assembler', async () => {
    mockReadProductQueue.mockReturnValue([makeProduct()]);
    const produced = await produceAllVideos();
    expect(produced).toBe(1);
    expect(mockAssembleVideo).toHaveBeenCalledTimes(1);
  });

  // NOTE: the "primary unavailable, fallback carries the batch" path cannot be
  // driven through produceAllVideos yet — it resolves its own selection from
  // config, and the registry holds exactly one generator, so no config can
  // produce a two-generator selection. It is covered at produceVideo level
  // above via an injected selection; wire it here once D3e registers a second.
  it('refuses the batch when the sole generator is unavailable', async () => {
    mockCheckFfmpeg.mockResolvedValue(false);
    mockReadProductQueue.mockReturnValue([makeProduct()]);
    const produced = await produceAllVideos();
    expect(produced).toBe(0);
    expect(mockAssembleVideo).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// D3d — A/B sampling. The split itself is pinned in ab-sampling.test.ts; what
// is exercised here is what produceVideo does with it: a second file, on its
// own paths, recorded on the manifest, and never able to sink the primary.
// ---------------------------------------------------------------------------

describe('produceVideo — A/B sampling', () => {
  /** A rate of 1 samples every product, so no id has to be hash-hunted here. */
  const ALWAYS = 1;

  function recordingGenerator(name: string, ok = true) {
    const generate = vi.fn(async (_request: VideoRequest) =>
      ok
        ? { ok: true, producedBy: name }
        : { ok: false, producedBy: name, failure: { kind: 'error' as const } },
    );
    return { generator: { name, isAvailable: async () => true, generate }, generate };
  }

  it('records the alternate arm on the result', async () => {
    const result = await produceVideo(
      makeProduct(),
      makeScript(),
      makeManifest(),
      selectionOf(fakeGenerator('kling', { ok: true }), fakeGenerator('ffmpeg-slideshow', { ok: true })),
      ALWAYS,
    );
    expect(result?.alternate?.generationMethod).toBe('ffmpeg-slideshow');
  });

  it('writes the alternate video beside the primary, not over it', async () => {
    const result = await produceVideo(
      makeProduct(),
      makeScript(),
      makeManifest(),
      selectionOf(fakeGenerator('kling', { ok: true }), fakeGenerator('ffmpeg-slideshow', { ok: true })),
      ALWAYS,
    );
    expect(result?.alternate?.videoPath).not.toBe(result?.videoPath);
  });

  it('gives the alternate its own thumbnail, so the shipping arm keeps its own', async () => {
    const result = await produceVideo(
      makeProduct(),
      makeScript(),
      makeManifest(),
      selectionOf(fakeGenerator('kling', { ok: true }), fakeGenerator('ffmpeg-slideshow', { ok: true })),
      ALWAYS,
    );
    expect(result?.alternate?.thumbnailPath).not.toBe(result?.thumbnailPath);
  });

  it('names the alternate video with the .alt marker', async () => {
    const result = await produceVideo(
      makeProduct(),
      makeScript(),
      makeManifest(),
      selectionOf(fakeGenerator('kling', { ok: true }), fakeGenerator('ffmpeg-slideshow', { ok: true })),
      ALWAYS,
    );
    expect(result?.alternate?.videoPath.endsWith('shop-1-final.alt.mp4')).toBe(true);
  });

  it('keeps the primary videoPath as the one the poster reads', async () => {
    const result = await produceVideo(
      makeProduct(),
      makeScript(),
      makeManifest(),
      selectionOf(fakeGenerator('kling', { ok: true }), fakeGenerator('ffmpeg-slideshow', { ok: true })),
      ALWAYS,
    );
    expect(result?.videoPath.endsWith('shop-1-final.mp4')).toBe(true);
  });

  it('hands the alternate generator the redirected output path', async () => {
    const alt = recordingGenerator('ffmpeg-slideshow');
    await produceVideo(
      makeProduct(),
      makeScript(),
      makeManifest(),
      selectionOf(fakeGenerator('kling', { ok: true }), alt.generator),
      ALWAYS,
    );
    expect(alt.generate.mock.calls[0]![0].outputPath).toMatch(/shop-1-final\.alt\.mp4$/);
  });

  it('runs the alternate exactly once', async () => {
    const alt = recordingGenerator('ffmpeg-slideshow');
    await produceVideo(
      makeProduct(),
      makeScript(),
      makeManifest(),
      selectionOf(fakeGenerator('kling', { ok: true }), alt.generator),
      ALWAYS,
    );
    expect(alt.generate).toHaveBeenCalledTimes(1);
  });

  it('does not sample when the rate is zero', async () => {
    const alt = recordingGenerator('ffmpeg-slideshow');
    const result = await produceVideo(
      makeProduct(),
      makeScript(),
      makeManifest(),
      selectionOf(fakeGenerator('kling', { ok: true }), alt.generator),
      0,
    );
    expect(result?.alternate).toBeUndefined();
  });

  it('leaves the alternate generator untouched when the rate is zero', async () => {
    const alt = recordingGenerator('ffmpeg-slideshow');
    await produceVideo(
      makeProduct(),
      makeScript(),
      makeManifest(),
      selectionOf(fakeGenerator('kling', { ok: true }), alt.generator),
      0,
    );
    expect(alt.generate).not.toHaveBeenCalled();
  });

  it('does not sample when there is no second generator to compare against', async () => {
    const result = await produceVideo(
      makeProduct(),
      makeScript(),
      makeManifest(),
      selectionOf(fakeGenerator('kling', { ok: true })),
      ALWAYS,
    );
    expect(result?.alternate).toBeUndefined();
  });

  it('does not sample against the generator that just carried a fallback', async () => {
    const alt = recordingGenerator('ffmpeg-slideshow');
    await produceVideo(
      makeProduct(),
      makeScript(),
      makeManifest(),
      selectionOf(fakeGenerator('kling', { ok: false, kind: 'unavailable' }), alt.generator),
      ALWAYS,
    );
    // One call for the fallback that produced the file, and no second one.
    expect(alt.generate).toHaveBeenCalledTimes(1);
  });

  it('still returns the primary video when the alternate fails', async () => {
    const result = await produceVideo(
      makeProduct(),
      makeScript(),
      makeManifest(),
      selectionOf(
        fakeGenerator('kling', { ok: true }),
        fakeGenerator('ffmpeg-slideshow', { ok: false, kind: 'error' }),
      ),
      ALWAYS,
    );
    expect(result?.videoPath.endsWith('shop-1-final.mp4')).toBe(true);
  });

  it('omits the alternate record when the alternate fails', async () => {
    const result = await produceVideo(
      makeProduct(),
      makeScript(),
      makeManifest(),
      selectionOf(
        fakeGenerator('kling', { ok: true }),
        fakeGenerator('ffmpeg-slideshow', { ok: false, kind: 'error' }),
      ),
      ALWAYS,
    );
    expect(result?.alternate).toBeUndefined();
  });

  it('does not log an error for a failed alternate — the product still shipped', async () => {
    await produceVideo(
      makeProduct(),
      makeScript(),
      makeManifest(),
      selectionOf(
        fakeGenerator('kling', { ok: true }),
        fakeGenerator('ffmpeg-slideshow', { ok: false, kind: 'error' }),
      ),
      ALWAYS,
    );
    expect(mockAppendError).not.toHaveBeenCalled();
  });

  it('never samples a product whose primary failed outright', async () => {
    const alt = recordingGenerator('ffmpeg-slideshow');
    const result = await produceVideo(
      makeProduct(),
      makeScript(),
      makeManifest(),
      selectionOf(fakeGenerator('kling', { ok: false, kind: 'rejected' }), alt.generator),
      ALWAYS,
    );
    expect(result).toBeNull();
  });

  it('defaults the rate to off when config omits abSampleRate', async () => {
    const alt = recordingGenerator('ffmpeg-slideshow');
    await produceVideo(
      makeProduct(),
      makeScript(),
      makeManifest(),
      selectionOf(fakeGenerator('kling', { ok: true }), alt.generator),
    );
    expect(alt.generate).not.toHaveBeenCalled();
  });

  it('reads the rate from config when the caller passes none', async () => {
    mockLoadConfig.mockReturnValue({
      video: {
        primaryGenerator: 'ffmpeg-slideshow',
        fallbackGenerator: '',
        abSampleRate: 1,
        targetResolution: '1080x1920',
        targetAspectRatio: '9:16',
        fontPath: '/font.ttf',
      },
    });
    const alt = recordingGenerator('ffmpeg-slideshow');
    await produceVideo(
      makeProduct(),
      makeScript(),
      makeManifest(),
      selectionOf(fakeGenerator('kling', { ok: true }), alt.generator),
    );
    expect(alt.generate).toHaveBeenCalledTimes(1);
  });
});
