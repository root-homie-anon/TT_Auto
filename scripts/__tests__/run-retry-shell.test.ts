import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { QueuedProduct } from '../../src/shared/types.js';

// ---------------------------------------------------------------------------
// TD14: the shell of `scripts/run-retry.ts` — `parseArgs` and `main`.
//
// The measured coverage floor in the repo was this script at stmts 57.69% /
// branch 64.86%, and the uncovered region (59-82, 250-336) was its two shell
// halves, not its logic. `scripts/__tests__/run-retry.test.ts` already covers
// `retryProduct` and the stage dispatch against the REAL decision tables; what
// nothing reached was the part that talks to the operator and to the lock:
//
//   `parseArgs` — the `--help` exit, the bad-argument exit, and the `console.warn`
//   loop that names a `config.json` retry key it had to ignore. That warning is
//   the ONLY signal a mis-typed config key produces; the merge itself is already
//   pinned in `retry-policy`'s own suite.
//
//   `main` — the exit when the pipeline is already locked, the ffmpeg halt notice,
//   the dead-letter listing on an empty sweep, the dry-run short-circuit, the
//   summary arithmetic that counts a dead-letter separately from a plain failure,
//   and the `finally` that releases the lock on every path including a throw.
//
// Why a second file rather than more describes in the first one: that file fixes
// `loadConfig` to `{ retry: {} }` and `getRetryableProducts` to `[]` as static
// module mocks, which is exactly right for exercising `retryProduct` and exactly
// wrong here — every test below needs to vary one of them. The mocking approach
// is inherited from it; only the knobs differ.
//
// `retry-policy.ts` and `retry-runner.ts` stay REAL, as in the first file, so the
// eligibility filter, the ffmpeg halt and the config-override validation are the
// genuine ones rather than a restatement.
// ---------------------------------------------------------------------------

const {
  mockLoadConfig,
  mockValidateEnvironment,
  mockReadProductQueue,
  mockWriteProductQueue,
  mockAppendError,
  mockGetRetryableProducts,
  mockAcquireLock,
  mockReleaseLock,
  mockGetLockInfo,
  mockCollectAssets,
  mockWriteScript,
  mockProduceVideo,
} = vi.hoisted(() => ({
  mockLoadConfig: vi.fn(),
  mockValidateEnvironment: vi.fn(),
  mockReadProductQueue: vi.fn(),
  mockWriteProductQueue: vi.fn(),
  mockAppendError: vi.fn(),
  mockGetRetryableProducts: vi.fn(),
  mockAcquireLock: vi.fn(),
  mockReleaseLock: vi.fn(),
  mockGetLockInfo: vi.fn(),
  mockCollectAssets: vi.fn(),
  mockWriteScript: vi.fn(),
  mockProduceVideo: vi.fn(),
}));

vi.mock('dotenv/config', () => ({}));

vi.mock('fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('fs')>();
  return { ...actual, existsSync: () => false, readFileSync: actual.readFileSync };
});

vi.mock('../../src/shared/config.js', () => ({
  getProjectRoot: () => '/tmp/tt-auto-retry-shell-test',
  loadConfig: mockLoadConfig,
  validateEnvironment: mockValidateEnvironment,
}));

vi.mock('../../src/shared/state.js', () => ({
  readProductQueue: mockReadProductQueue,
  writeProductQueue: mockWriteProductQueue,
  appendError: mockAppendError,
  getRetryableProducts: mockGetRetryableProducts,
}));

vi.mock('../../src/shared/lock.js', () => ({
  acquireLock: mockAcquireLock,
  releaseLock: mockReleaseLock,
  getLockInfo: mockGetLockInfo,
}));

vi.mock('../../src/asset-collector/index.js', () => ({ collectAssets: mockCollectAssets }));
vi.mock('../../src/scriptwriter/index.js', () => ({ writeScript: mockWriteScript }));
vi.mock('../../src/video-producer/index.js', () => ({ produceVideo: mockProduceVideo }));

const { parseArgs, main } = await import('../run-retry.js');

// ---------------------------------------------------------------------------
// Harness
// ---------------------------------------------------------------------------

/** Thrown in place of a real `process.exit`, so the call site stops where it would. */
class ExitCalled extends Error {
  constructor(readonly code: number | undefined) {
    super(`process.exit(${code})`);
  }
}

let logs: string[] = [];
let errors: string[] = [];
let warnings: string[] = [];
let originalArgv: string[];

function setArgv(...args: string[]): void {
  process.argv = ['node', '/tmp/tt-auto-retry-shell-test/scripts/run-retry.ts', ...args];
}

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
    status: 'assets_failed',
    soldCount: 100,
    price: '$20',
    rating: 4.8,
    reviewCount: 50,
    sellerName: 'Seller',
    imageUrl: 'https://example.test/i.jpg',
    ...overrides,
  } as QueuedProduct;
}

/** A mutable queue behind `readProductQueue`/`writeProductQueue`, as in the first file. */
let queue: QueuedProduct[] = [];

function installQueue(...products: QueuedProduct[]): void {
  queue = products.map((p) => ({ ...p }));
  mockReadProductQueue.mockImplementation(() => queue.map((p) => ({ ...p })));
  mockWriteProductQueue.mockImplementation((next: QueuedProduct[]) => {
    queue = next.map((p) => ({ ...p }));
  });
}

beforeEach(() => {
  // `clearAllMocks` keeps implementations, so an implementation installed by one
  // test would answer every later one that forgot to install its own.
  vi.resetAllMocks();
  queue = [];
  logs = [];
  errors = [];
  warnings = [];
  originalArgv = process.argv;

  vi.spyOn(console, 'log').mockImplementation((...parts: unknown[]) => {
    logs.push(parts.map(String).join(' '));
  });
  vi.spyOn(console, 'error').mockImplementation((...parts: unknown[]) => {
    errors.push(parts.map(String).join(' '));
  });
  vi.spyOn(console, 'warn').mockImplementation((...parts: unknown[]) => {
    warnings.push(parts.map(String).join(' '));
  });
  vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
    throw new ExitCalled(code);
  }) as never);

  // Defaults every test can override: a clean config, a free lock, no candidates.
  mockLoadConfig.mockReturnValue({ retry: {} });
  mockAcquireLock.mockReturnValue(true);
  mockGetRetryableProducts.mockReturnValue([]);
  mockGetLockInfo.mockReturnValue(null);
  installQueue();
});

afterEach(() => {
  process.argv = originalArgv;
  vi.restoreAllMocks();
});

// ---------------------------------------------------------------------------
// parseArgs — the half a test could not reach because it was not exported
// ---------------------------------------------------------------------------

describe('parseArgs', () => {
  it('resolves a bare invocation to no filters and no overrides', () => {
    setArgv();

    expect(parseArgs()).toEqual({
      statusFilter: null,
      productFilter: null,
      overrides: undefined,
      dryRun: false,
    });
  });

  it('carries the parsed filters and dry-run flag through', () => {
    setArgv('--status', 'video_failed', '--product', 'shop-9', '--dry-run');

    const parsed = parseArgs();

    expect(parsed.statusFilter).toBe('video_failed');
    expect(parsed.productFilter).toBe('shop-9');
    expect(parsed.dryRun).toBe(true);
  });

  it('prints usage and exits 0 on --help', () => {
    setArgv('--help');

    expect(() => parseArgs()).toThrow(ExitCalled);
    expect(logs.length).toBeGreaterThan(0);
  });

  it('exits 0 rather than 1 on --help, so a help request is not a failed run', () => {
    setArgv('-h');

    try {
      parseArgs();
      expect.unreachable('parseArgs should have exited');
    } catch (err) {
      expect((err as ExitCalled).code).toBe(0);
    }
  });

  it('does not read config.json when it is only printing usage', () => {
    setArgv('--help');

    expect(() => parseArgs()).toThrow(ExitCalled);
    expect(mockLoadConfig).not.toHaveBeenCalled();
  });

  it('names the offending argument on stderr and exits 1', () => {
    setArgv('--nonsense');

    try {
      parseArgs();
      expect.unreachable('parseArgs should have exited');
    } catch (err) {
      expect((err as ExitCalled).code).toBe(1);
    }
    expect(errors.join('\n')).toContain('--nonsense');
  });

  it('exits 1 when a flag that takes a value is given none', () => {
    setArgv('--status');

    try {
      parseArgs();
      expect.unreachable('parseArgs should have exited');
    } catch (err) {
      expect((err as ExitCalled).code).toBe(1);
    }
  });

  it('layers config.json under the command line', () => {
    mockLoadConfig.mockReturnValue({ retry: { maxAttempts: { assets: 7 } } });
    setArgv();

    expect(parseArgs().overrides).toEqual({ maxAttempts: { assets: 7 } });
  });

  it('lets a flag outrank the config value it names', () => {
    mockLoadConfig.mockReturnValue({ retry: { maxAttempts: { assets: 7 } } });
    setArgv('--max-attempts', '2');

    const overrides = parseArgs().overrides;

    expect(overrides?.maxAttempts?.assets).toBe(2);
  });

  // The whole reason this function is worth covering: a mis-typed config key is
  // ignored silently apart from this one line, and nothing asserted it is emitted
  // or that it names the value an operator would be looking for.
  it('warns when config.json holds a retry value it has to ignore', () => {
    mockLoadConfig.mockReturnValue({ retry: { maxAttempts: { assets: -1 } } });
    setArgv();

    parseArgs();

    expect(warnings.join('\n')).toContain('retry.maxAttempts.assets');
  });

  it('names the rejected value in the warning, not just the key', () => {
    mockLoadConfig.mockReturnValue({ retry: { maxAttempts: { assets: -1 } } });
    setArgv();

    parseArgs();

    expect(warnings.join('\n')).toContain('-1');
  });

  it('says it is falling back to the default, so the warning is actionable', () => {
    mockLoadConfig.mockReturnValue({ retry: { cooldownMinutes: { assets: 'soon' } } });
    setArgv();

    parseArgs();

    expect(warnings.join('\n')).toContain('Using the default');
  });

  it('warns once per rejected key rather than once for the block', () => {
    mockLoadConfig.mockReturnValue({
      retry: {
        maxAttempts: { assets: -1 },
        cooldownMinutes: { assets: 'soon' },
      },
    });
    setArgv();

    parseArgs();

    expect(warnings).toHaveLength(2);
  });

  it('ignores a retry block that is not an object at all, with a warning', () => {
    mockLoadConfig.mockReturnValue({ retry: 'yes please' });
    setArgv();

    const parsed = parseArgs();

    expect(parsed.overrides).toBeUndefined();
    expect(warnings.join('\n')).toContain('retry');
  });

  it('stays silent when config.json has no retry block', () => {
    mockLoadConfig.mockReturnValue({});
    setArgv();

    parseArgs();

    expect(warnings).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// main — the sweep's lock handling, short-circuits and summary
// ---------------------------------------------------------------------------

describe('main lock handling', () => {
  it('exits 1 rather than sweeping when the pipeline is already locked', async () => {
    mockAcquireLock.mockReturnValue(false);
    mockGetLockInfo.mockReturnValue({
      pid: 4242,
      label: 'pipeline',
      since: '2026-10-08T09:00:00.000Z',
    });
    setArgv();

    await expect(main()).rejects.toThrow(ExitCalled);
  });

  it('names the holding process so an operator can check whether it is alive', async () => {
    mockAcquireLock.mockReturnValue(false);
    mockGetLockInfo.mockReturnValue({
      pid: 4242,
      label: 'pipeline',
      since: '2026-10-08T09:00:00.000Z',
    });
    setArgv();

    await expect(main()).rejects.toThrow(ExitCalled);

    const text = errors.join('\n');
    expect(text).toContain('4242');
    expect(text).toContain('pipeline');
  });

  it('tells the operator how to clear a stale lock', async () => {
    mockAcquireLock.mockReturnValue(false);
    mockGetLockInfo.mockReturnValue(null);
    setArgv();

    await expect(main()).rejects.toThrow(ExitCalled);

    expect(errors.join('\n')).toContain('state/.lock');
  });

  it('does not select any candidates when it could not take the lock', async () => {
    mockAcquireLock.mockReturnValue(false);
    setArgv();

    await expect(main()).rejects.toThrow(ExitCalled);

    expect(mockGetRetryableProducts).not.toHaveBeenCalled();
  });

  // The lock is taken before the sweep and released in a `finally`, so every exit
  // path has to give it back — a sweep that throws must not strand the pipeline.
  it('releases the lock after a clean sweep', async () => {
    setArgv();

    await main();

    expect(mockReleaseLock).toHaveBeenCalledTimes(1);
  });

  it('releases the lock when the sweep throws', async () => {
    mockGetRetryableProducts.mockImplementation(() => {
      throw new Error('state unreadable');
    });
    setArgv();

    await expect(main()).rejects.toThrow('state unreadable');

    expect(mockReleaseLock).toHaveBeenCalledTimes(1);
  });

  it('does not release a lock it never acquired', async () => {
    mockAcquireLock.mockReturnValue(false);
    setArgv();

    await expect(main()).rejects.toThrow(ExitCalled);

    expect(mockReleaseLock).not.toHaveBeenCalled();
  });

  it('validates the environment before taking the lock', async () => {
    setArgv();

    await main();

    expect(mockValidateEnvironment).toHaveBeenCalled();
  });
});

describe('main with nothing to retry', () => {
  it('reports that there is nothing to do', async () => {
    setArgv();

    await main();

    expect(logs.join('\n')).toContain('No failed products to retry.');
  });

  it('runs no stage when there are no candidates', async () => {
    setArgv();

    await main();

    expect(mockCollectAssets).not.toHaveBeenCalled();
  });

  // The dead-letter listing is the one thing an otherwise-empty sweep is for:
  // a product that has exhausted its retries is invisible everywhere else on the CLI.
  it('lists dead-lettered products so an empty sweep is not silent about them', async () => {
    installQueue(
      makeProduct({ id: 'p-dead', tiktokShopId: 'shop-dead', status: 'dead_letter', retryCount: 3 })
    );
    setArgv();

    await main();

    const text = logs.join('\n');
    expect(text).toContain('shop-dead');
    expect(text).toContain('1 dead-lettered product(s)');
  });

  it('reports the retry count a dead-lettered product burned', async () => {
    installQueue(
      makeProduct({ id: 'p-dead', status: 'dead_letter', retryCount: 3 })
    );
    setArgv();

    await main();

    expect(logs.join('\n')).toContain('3 retries');
  });

  it('treats a dead-lettered product with no retryCount as zero rather than printing undefined', async () => {
    installQueue(makeProduct({ id: 'p-dead', status: 'dead_letter', retryCount: undefined }));
    setArgv();

    await main();

    expect(logs.join('\n')).toContain('0 retries');
  });

  it('says nothing about dead letters when there are none', async () => {
    installQueue(makeProduct({ status: 'post_ready' }));
    setArgv();

    await main();

    expect(logs.join('\n')).not.toContain('dead-lettered');
  });
});

describe('main candidate listing', () => {
  it('lists each candidate with its status and attempt number', async () => {
    mockGetRetryableProducts.mockReturnValue([makeProduct()]);
    installQueue(makeProduct());
    setArgv('--dry-run');

    await main();

    const text = logs.join('\n');
    expect(text).toContain('shop-1');
    expect(text).toContain('[assets_failed]');
  });

  it('counts the attempt from the failures already recorded for that stage', async () => {
    const product = makeProduct({
      failHistory: [
        { status: 'assets_failed', error: 'Insufficient images', timestamp: '2026-10-01T00:00:00.000Z' },
        { status: 'video_failed', error: 'ffmpeg exited 1', timestamp: '2026-10-02T00:00:00.000Z' },
      ] as QueuedProduct['failHistory'],
    });
    mockGetRetryableProducts.mockReturnValue([product]);
    installQueue(product);
    setArgv('--dry-run');

    await main();

    // One prior assets_failed record, so this is attempt 2 — the video_failed
    // record belongs to a different stage's cap and must not be counted here.
    expect(logs.join('\n')).toContain('attempt 2/');
  });

  it('reports how many candidates it found', async () => {
    mockGetRetryableProducts.mockReturnValue([makeProduct(), makeProduct({ id: 'p-2' })]);
    installQueue();
    setArgv('--dry-run');

    await main();

    expect(logs.join('\n')).toContain('Found 2 product(s) to retry');
  });
});

describe('main --dry-run', () => {
  it('says it took no action', async () => {
    mockGetRetryableProducts.mockReturnValue([makeProduct()]);
    installQueue(makeProduct());
    setArgv('--dry-run');

    await main();

    expect(logs.join('\n')).toContain('--dry-run: no action taken.');
  });

  it('runs no stage', async () => {
    mockGetRetryableProducts.mockReturnValue([makeProduct()]);
    installQueue(makeProduct());
    setArgv('--dry-run');

    await main();

    expect(mockCollectAssets).not.toHaveBeenCalled();
  });

  it('writes nothing back to the queue', async () => {
    mockGetRetryableProducts.mockReturnValue([makeProduct()]);
    installQueue(makeProduct());
    setArgv('--dry-run');

    await main();

    expect(mockWriteProductQueue).not.toHaveBeenCalled();
  });

  it('still releases the lock', async () => {
    mockGetRetryableProducts.mockReturnValue([makeProduct()]);
    installQueue(makeProduct());
    setArgv('--dry-run');

    await main();

    expect(mockReleaseLock).toHaveBeenCalledTimes(1);
  });
});

describe('main ffmpeg halt', () => {
  // `selectRetryCandidates` and `hasFfmpegHalt` are the REAL ones: the halt is
  // carried by a product whose last recorded error holds the ffmpeg signature, so
  // nothing here sets a flag the production path would not have set itself.
  function haltedVideoProduct(): QueuedProduct {
    return makeProduct({
      id: 'p-video',
      tiktokShopId: 'shop-video',
      status: 'video_failed',
      failHistory: [
        {
          status: 'video_failed',
          error: 'ffmpeg not installed or not in PATH',
          timestamp: '2026-10-07T00:00:00.000Z',
        },
      ] as QueuedProduct['failHistory'],
    });
  }

  it('tells the operator ffmpeg is what stopped the video retries', async () => {
    mockGetRetryableProducts.mockReturnValue([haltedVideoProduct()]);
    installQueue();
    setArgv();

    await main();

    expect(errors.join('\n')).toContain('ffmpeg not installed or not in PATH');
  });

  it('records the halt as a run error, not just a console line', async () => {
    mockGetRetryableProducts.mockReturnValue([haltedVideoProduct()]);
    installQueue();
    setArgv();

    await main();

    expect(mockAppendError).toHaveBeenCalledWith(
      expect.objectContaining({ agent: 'retry' })
    );
  });

  it('drops the video retries rather than spending an attempt each', async () => {
    mockGetRetryableProducts.mockReturnValue([haltedVideoProduct()]);
    installQueue();
    setArgv();

    await main();

    expect(mockProduceVideo).not.toHaveBeenCalled();
    expect(logs.join('\n')).toContain('No failed products to retry.');
  });

  it('leaves a non-video retry in the sweep while the video stage sits out', async () => {
    mockGetRetryableProducts.mockReturnValue([haltedVideoProduct(), makeProduct()]);
    installQueue();
    setArgv('--dry-run');

    await main();

    const text = logs.join('\n');
    expect(text).toContain('Found 1 product(s) to retry');
    expect(text).toContain('shop-1');
  });
});

describe('main summary', () => {
  it('counts a successful retry as succeeded', async () => {
    const product = makeProduct();
    mockGetRetryableProducts.mockReturnValue([product]);
    installQueue(product);
    mockCollectAssets.mockResolvedValue({ ok: true, manifest: { productId: 'shop-1' } });
    setArgv();

    await main();

    expect(logs.join('\n')).toContain('Succeeded:    1');
  });

  // The arithmetic worth pinning: a failure and a dead-letter are both "not
  // succeeded", and the only thing separating them is a re-read of the queue
  // after the stage ran. Collapsing them would hide the products that have
  // stopped being retried at all.
  // A transient error, deliberately NOT one of `assets_failed`'s structural
  // signatures: those dead-letter on the first attempt, so using one here would
  // make this test and the next one assert the same branch.
  it('counts a transient failure as failed rather than dead-lettered', async () => {
    const product = makeProduct();
    mockGetRetryableProducts.mockReturnValue([product]);
    installQueue(product);
    mockCollectAssets.mockResolvedValue({ ok: false, error: 'ScrapeCreators 503' });
    setArgv();

    await main();

    const text = logs.join('\n');
    expect(text).toContain('Failed:       1');
    expect(text).toContain('Dead-lettered: 0');
  });

  // `Insufficient images` is on `assets_failed`'s structural list, so the product is
  // dead-lettered immediately — retrying it would fail identically. The summary has to
  // separate that from a transient failure, because a dead-lettered product has stopped
  // being retried at all and nothing else on the CLI says so.
  it('counts a structurally-failed product as dead-lettered, not as failed', async () => {
    const product = makeProduct();
    mockGetRetryableProducts.mockReturnValue([product]);
    installQueue(product);
    mockCollectAssets.mockResolvedValue({ ok: false, error: 'Insufficient images' });
    setArgv();

    await main();

    const text = logs.join('\n');
    expect(text).toContain('Dead-lettered: 1');
    expect(text).toContain('Failed:       0');
  });

  it('retries every candidate rather than stopping at the first failure', async () => {
    const first = makeProduct({ id: 'p-1' });
    const second = makeProduct({ id: 'p-2', tiktokShopId: 'shop-2' });
    mockGetRetryableProducts.mockReturnValue([first, second]);
    installQueue(first, second);
    mockCollectAssets.mockResolvedValue({ ok: false, error: 'Insufficient images' });
    setArgv();

    await main();

    expect(mockCollectAssets).toHaveBeenCalledTimes(2);
  });

  it('prints a summary even when every retry failed', async () => {
    const product = makeProduct();
    mockGetRetryableProducts.mockReturnValue([product]);
    installQueue(product);
    mockCollectAssets.mockResolvedValue({ ok: false, error: 'Insufficient images' });
    setArgv();

    await main();

    expect(logs.join('\n')).toContain('--- Retry Summary ---');
  });
});

describe('main filters', () => {
  it('passes the resolved overrides to the eligibility query', async () => {
    mockLoadConfig.mockReturnValue({ retry: { maxAttempts: { assets: 7 } } });
    setArgv();

    await main();

    expect(mockGetRetryableProducts).toHaveBeenCalledWith(expect.any(Date), {
      maxAttempts: { assets: 7 },
    });
  });

  it('narrows the sweep to one product when --product names it', async () => {
    const wanted = makeProduct({ id: 'p-1', tiktokShopId: 'shop-1' });
    const other = makeProduct({ id: 'p-2', tiktokShopId: 'shop-2' });
    mockGetRetryableProducts.mockReturnValue([wanted, other]);
    installQueue(wanted, other);
    setArgv('--product', 'shop-2', '--dry-run');

    await main();

    const text = logs.join('\n');
    expect(text).toContain('Found 1 product(s) to retry');
    expect(text).toContain('shop-2');
  });

  it('narrows the sweep to one status when --status names it', async () => {
    const assets = makeProduct({ id: 'p-1', status: 'assets_failed' });
    const script = makeProduct({ id: 'p-2', tiktokShopId: 'shop-2', status: 'script_failed' });
    mockGetRetryableProducts.mockReturnValue([assets, script]);
    installQueue(assets, script);
    setArgv('--status', 'script_failed', '--dry-run');

    await main();

    expect(logs.join('\n')).toContain('Found 1 product(s) to retry');
  });
});
