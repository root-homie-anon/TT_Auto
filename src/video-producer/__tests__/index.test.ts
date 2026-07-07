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

import { produceVideo, produceAllVideos } from '../index.js';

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
  mockAssembleVideo.mockResolvedValue(true);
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
    mockAssembleVideo.mockResolvedValue(false);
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
  it('returns 0 and logs when ffmpeg is unavailable, without reading the queue', async () => {
    mockCheckFfmpeg.mockResolvedValue(false);
    const produced = await produceAllVideos();
    expect(produced).toBe(0);
    expect(mockReadProductQueue).not.toHaveBeenCalled();
    expect(mockAppendError).toHaveBeenCalledWith(
      expect.objectContaining({ message: 'ffmpeg not installed or not in PATH' }),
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
    mockAssembleVideo.mockResolvedValue(false);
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
