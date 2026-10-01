import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { QueuedProduct } from '../../src/shared/types.js';

// ---------------------------------------------------------------------------
// The first test file for `scripts/run-video.ts`. Like the other entry points,
// it was untestable rather than untested: `main()` ran at import time, so
// importing it would have taken the pipeline lock and started producing a video.
//
// The property worth pinning is not any one step — it is the LOCK. This script
// takes `state/.lock` and every one of its exits has to give it back. Three of
// them did not: `releaseLock()` sat on the happy path only, and the three
// failure exits inside the locked region called `process.exit(1)`, which
// terminates the process without unwinding. That matters twice over, because it
// means a `finally` alone would not have fixed it either — a test that only
// asserted "there is a finally" would pass against code that still strands the
// lock.
//
// The consequence is not theoretical and not rare. A missing asset manifest is
// a routine, expected outcome — the script's own message is "Run asset
// collection first." It left behind a lock file naming a pid that no longer
// exists, and `acquireLock` deliberately refuses to reclaim a dead pid until
// the lock is older than `maxRunMinutes * 2` (`lock.ts:78-86`), on the reasoning
// that a just-crashed run should not be taken over mid-pipeline. So one routine
// `npm run video` failure blocked `npm run pipeline` and `npm run retry` for up
// to two hours, reporting "Lock held by dead pid=... Blocking."
//
// Boundary mocks only: fs, config, state, lock, and the three stage modules.
// ---------------------------------------------------------------------------

const {
  mockExistsSync,
  mockReadFileSync,
  mockGetProjectRoot,
  mockReadProductQueue,
  mockWriteProductQueue,
  mockWriteScript,
  mockProduceVideo,
  mockBuildPostingPackage,
  mockAcquireLock,
  mockReleaseLock,
  mockGetLockInfo,
} = vi.hoisted(() => ({
  mockExistsSync: vi.fn(),
  mockReadFileSync: vi.fn(),
  mockGetProjectRoot: vi.fn(() => '/repo'),
  mockReadProductQueue: vi.fn(),
  mockWriteProductQueue: vi.fn(),
  mockWriteScript: vi.fn(),
  mockProduceVideo: vi.fn(),
  mockBuildPostingPackage: vi.fn(),
  mockAcquireLock: vi.fn(),
  mockReleaseLock: vi.fn(),
  mockGetLockInfo: vi.fn(),
}));

vi.mock('fs', () => ({
  existsSync: mockExistsSync,
  readFileSync: mockReadFileSync,
}));
vi.mock('../../src/shared/config.js', () => ({ getProjectRoot: mockGetProjectRoot }));
vi.mock('../../src/shared/state.js', () => ({
  readProductQueue: mockReadProductQueue,
  writeProductQueue: mockWriteProductQueue,
}));
vi.mock('../../src/scriptwriter/index.js', () => ({ writeScript: mockWriteScript }));
vi.mock('../../src/video-producer/index.js', () => ({ produceVideo: mockProduceVideo }));
vi.mock('../../src/content-manager/index.js', () => ({
  buildPostingPackage: mockBuildPostingPackage,
}));
vi.mock('../../src/shared/lock.js', () => ({
  acquireLock: mockAcquireLock,
  releaseLock: mockReleaseLock,
  getLockInfo: mockGetLockInfo,
}));

import { main } from '../run-video.js';

const MANIFEST = '/repo/output/assets/shop-1/meta.json';
const SCRIPT = '/repo/output/assets/shop-1/script.json';

function makeProduct(overrides: Partial<QueuedProduct> = {}): QueuedProduct {
  return {
    id: 'p-1',
    productName: 'Magnesium Glycinate 500mg',
    productUrl: 'https://example.test/p-1',
    tiktokShopId: 'shop-1',
    category: 'supplements',
    commissionRate: 0.2,
    shopPerformanceScore: 97,
    score: 80,
    scoreBreakdown: {},
    researchedAt: '2026-09-01T00:00:00.000Z',
    status: 'assets_ready',
    soldCount: 100,
    price: '$20',
    rating: 4.8,
    reviewCount: 50,
    sellerName: 'Seller',
    imageUrl: 'https://example.test/i.jpg',
    ...overrides,
  } as QueuedProduct;
}

class ExitCalled extends Error {
  constructor(readonly code: number | undefined) {
    super(`process.exit(${code})`);
  }
}

let argv: string[];
let exitSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  vi.clearAllMocks();

  argv = process.argv;
  process.argv = ['node', 'scripts/run-video.ts', 'shop-1'];
  process.exitCode = undefined;

  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  exitSpy = vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
    throw new ExitCalled(code);
  }) as never);

  mockGetProjectRoot.mockReturnValue('/repo');
  mockReadProductQueue.mockReturnValue([makeProduct()]);
  mockAcquireLock.mockReturnValue(true);
  // Default: the manifest is present and there is no cached script.
  mockExistsSync.mockImplementation((p: string) => p === MANIFEST);
  mockReadFileSync.mockReturnValue(JSON.stringify({ images: [] }));
  mockWriteScript.mockResolvedValue({ ok: true, script: { hook: 'h' } });
  mockProduceVideo.mockResolvedValue({ ok: true, result: { videoPath: '/repo/out.mp4' } });
  mockBuildPostingPackage.mockReturnValue({ dir: '/repo/output/ready/shop-1' });
});

afterEach(() => {
  process.argv = argv;
  process.exitCode = undefined;
  vi.restoreAllMocks();
});

// --- the lock -------------------------------------------------------------
// Each of these four exits from the locked region must give the lock back. The
// pre-fix code released it on exactly one of them (the first).

describe('run-video releases the pipeline lock on every exit from the locked region', () => {
  it('releases it after a successful run', async () => {
    await main();
    expect(mockReleaseLock).toHaveBeenCalledTimes(1);
  });

  it('releases it when the asset manifest is missing', async () => {
    mockExistsSync.mockReturnValue(false);
    await main();
    expect(mockReleaseLock).toHaveBeenCalledTimes(1);
  });

  it('releases it when script generation fails', async () => {
    mockWriteScript.mockResolvedValue({ ok: false, error: 'script model refused' });
    await main();
    expect(mockReleaseLock).toHaveBeenCalledTimes(1);
  });

  it('releases it when video production fails', async () => {
    mockProduceVideo.mockResolvedValue({ ok: false, error: 'ffmpeg not found' });
    await main();
    expect(mockReleaseLock).toHaveBeenCalledTimes(1);
  });

  it('releases it when a stage throws rather than returning a failure', async () => {
    mockProduceVideo.mockRejectedValue(new Error('render host died'));
    await expect(main()).rejects.toThrow('render host died');
    expect(mockReleaseLock).toHaveBeenCalledTimes(1);
  });
});

// A failure inside the lock still has to be a failing run. Returning instead of
// calling process.exit keeps the finally reachable; the exit STATUS has to
// survive that change or the fix trades a stranded lock for a silent failure.
describe('run-video still reports a failure inside the locked region as one', () => {
  it('sets a non-zero exit code when the asset manifest is missing', async () => {
    mockExistsSync.mockReturnValue(false);
    await main();
    expect(process.exitCode).toBe(1);
  });

  it('sets a non-zero exit code when script generation fails', async () => {
    mockWriteScript.mockResolvedValue({ ok: false, error: 'script model refused' });
    await main();
    expect(process.exitCode).toBe(1);
  });

  it('sets a non-zero exit code when video production fails', async () => {
    mockProduceVideo.mockResolvedValue({ ok: false, error: 'ffmpeg not found' });
    await main();
    expect(process.exitCode).toBe(1);
  });

  it('leaves the exit code alone on a successful run', async () => {
    await main();
    expect(process.exitCode).toBeUndefined();
  });

  it('does not call process.exit from inside the locked region', async () => {
    mockExistsSync.mockReturnValue(false);
    await main();
    expect(exitSpy).not.toHaveBeenCalled();
  });
});

// The two exits BEFORE the lock is held must not release it — releasing a lock
// this process does not own is how one run steals another's.
describe('run-video does not touch the lock before it holds it', () => {
  it('does not release the lock when another process holds it', async () => {
    mockAcquireLock.mockReturnValue(false);
    mockGetLockInfo.mockReturnValue({ pid: 999, label: 'pipeline', since: 'then' });
    await expect(main()).rejects.toThrow(ExitCalled);
    expect(mockReleaseLock).not.toHaveBeenCalled();
  });

  it('does not acquire or release the lock when the product id is unknown', async () => {
    mockReadProductQueue.mockReturnValue([makeProduct({ tiktokShopId: 'other', id: 'other' })]);
    await expect(main()).rejects.toThrow(ExitCalled);
    expect(mockAcquireLock).not.toHaveBeenCalled();
    expect(mockReleaseLock).not.toHaveBeenCalled();
  });

  it('does not acquire the lock when invoked with no product id', async () => {
    process.argv = ['node', 'scripts/run-video.ts'];
    await main();
    expect(mockAcquireLock).not.toHaveBeenCalled();
    expect(mockReleaseLock).not.toHaveBeenCalled();
  });
});

// --- what the run actually does ------------------------------------------

describe('run-video stage sequencing', () => {
  it('reuses a cached script only when the product has moved past assets_ready', async () => {
    mockReadProductQueue.mockReturnValue([makeProduct({ status: 'script_ready' })]);
    mockExistsSync.mockReturnValue(true);
    mockReadFileSync.mockReturnValue(JSON.stringify({ hook: 'cached' }));
    await main();
    expect(mockWriteScript).not.toHaveBeenCalled();
  });

  // A product still at assets_ready regenerates even with a script.json on
  // disk: that file belongs to an earlier attempt whose status never advanced.
  it('regenerates the script for an assets_ready product despite a cached script file', async () => {
    mockExistsSync.mockReturnValue(true);
    await main();
    expect(mockWriteScript).toHaveBeenCalledTimes(1);
  });

  it('advances the product to video_ready after the video is produced', async () => {
    await main();
    const written = mockWriteProductQueue.mock.calls.at(-1)?.[0] as QueuedProduct[];
    expect(written[0]!.status).toBe('video_ready');
  });

  it('does not produce a video when script generation failed', async () => {
    mockWriteScript.mockResolvedValue({ ok: false, error: 'script model refused' });
    await main();
    expect(mockProduceVideo).not.toHaveBeenCalled();
  });

  it('does not package a posting folder when video production failed', async () => {
    mockProduceVideo.mockResolvedValue({ ok: false, error: 'ffmpeg not found' });
    await main();
    expect(mockBuildPostingPackage).not.toHaveBeenCalled();
  });

  it('packages the video path the producer reported', async () => {
    await main();
    expect(mockBuildPostingPackage).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'p-1' }),
      '/repo/out.mp4',
    );
  });

  it('accepts a product addressed by its internal id as well as its shop id', async () => {
    process.argv = ['node', 'scripts/run-video.ts', 'p-1'];
    await main();
    expect(mockProduceVideo).toHaveBeenCalledTimes(1);
  });
});
