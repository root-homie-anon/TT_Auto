import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { QueuedProduct, AssetManifest } from '../../shared/types.js';

// ---------------------------------------------------------------------------
// Boundary mocks — the LLM SDK, fs, config, and state persistence.
// The pure collaborators (selectFormat / buildScriptPrompt / parseScriptResponse)
// are kept REAL so the orchestration is exercised against genuine parsing.
// ---------------------------------------------------------------------------

const {
  mockCreate,
  mockReadFileSync,
  mockWriteFileSync,
  mockExistsSync,
  mockReadProductQueue,
  mockWriteProductQueue,
  mockAppendError,
  mockReadAnalystSignals,
} = vi.hoisted(() => ({
  mockCreate: vi.fn(),
  mockReadFileSync: vi.fn(),
  mockWriteFileSync: vi.fn(),
  mockExistsSync: vi.fn(),
  mockReadProductQueue: vi.fn(),
  mockWriteProductQueue: vi.fn(),
  mockAppendError: vi.fn(),
  mockReadAnalystSignals: vi.fn(),
}));

vi.mock('@anthropic-ai/sdk', () => ({
  default: class {
    messages = { create: mockCreate };
  },
}));

// Keep the rest of fs real; only intercept the three functions the shell +
// prompt-builder use. readFileSync is path-aware: meta.json → manifest JSON,
// anything else (prompt-builder's shared/*.md) → a harmless stub.
vi.mock('fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('fs')>();
  return {
    ...actual,
    readFileSync: mockReadFileSync,
    writeFileSync: mockWriteFileSync,
    existsSync: mockExistsSync,
  };
});

vi.mock('../../shared/config.js', () => ({
  getProjectRoot: () => '/tmp/tt-auto-test',
}));

vi.mock('../../shared/state.js', () => ({
  readProductQueue: mockReadProductQueue,
  writeProductQueue: mockWriteProductQueue,
  appendError: mockAppendError,
  readAnalystSignals: mockReadAnalystSignals,
}));

import { writeScript, writeAllScripts } from '../index.js';

// ---------------------------------------------------------------------------
// Factories
// ---------------------------------------------------------------------------

function makeProduct(overrides: Partial<QueuedProduct> = {}): QueuedProduct {
  return {
    id: 'row-1',
    productName: 'Magnesium Glycinate Complex',
    productUrl: 'https://tiktokshop.com/product/mag',
    tiktokShopId: 'shop-mag-1',
    category: 'supplements',
    commissionRate: 0.2,
    shopPerformanceScore: 96,
    score: 82,
    scoreBreakdown: {
      salesVelocity: 25,
      shopPerformance: 20,
      videoEngagement: 12,
      assetAvailability: 8,
    },
    researchedAt: '2026-07-01T00:00:00.000Z',
    status: 'assets_ready',
    soldCount: 1200,
    price: '$19.99',
    rating: 4.7,
    reviewCount: 340,
    sellerName: 'HealthShop',
    imageUrl: 'https://img/mag.jpg',
    ...overrides,
  };
}

function makeManifest(overrides: Partial<AssetManifest> = {}): AssetManifest {
  return {
    productId: 'shop-mag-1',
    productName: 'Magnesium Glycinate Complex',
    productUrl: 'https://tiktokshop.com/product/mag',
    sellerName: 'HealthShop',
    price: '$19.99',
    commissionRate: 0.2,
    description: 'Highly absorbable magnesium for sleep and recovery.',
    keyBenefits: ['better sleep', 'muscle recovery', 'calm'],
    ingredientsOrSpecs: ['300mg Magnesium Glycinate'],
    topReviews: [{ rating: 5, text: 'Great!', reviewerName: 'Ann', isVerified: true }],
    images: [
      '/tmp/tt-auto-test/output/assets/shop-mag-1/1.jpg',
      '/tmp/tt-auto-test/output/assets/shop-mag-1/2.jpg',
      '/tmp/tt-auto-test/output/assets/shop-mag-1/3.jpg',
    ],
    hasVideo: false,
    videoPath: '',
    assetQualityScore: 80,
    collectedAt: '2026-07-01T00:00:00.000Z',
    ...overrides,
  };
}

const VALID_SCRIPT_TEXT = JSON.stringify({
  hook: { text: 'You are not tired — you are magnesium deficient.', displaySeconds: 3 },
  voiceover: 'Most people are low on magnesium...',
  overlays: [{ text: 'Sleep better', startSecond: 0, endSecond: 3 }],
  caption: 'The mineral your sleep was missing',
  hashtags: ['#tiktokshop', '#healthiswealth'],
});

function textResponse(text: string) {
  return { content: [{ type: 'text', text }] };
}

/** The product entry from the most recent writeProductQueue(...) call. */
function lastWrittenProduct(id: string): QueuedProduct {
  const call = mockWriteProductQueue.mock.calls.at(-1);
  if (!call) throw new Error('writeProductQueue was never called');
  const queue = call[0] as QueuedProduct[];
  const found = queue.find((p) => p.id === id);
  if (!found) throw new Error(`product ${id} not found in written queue`);
  return found;
}

// A currently-configured manifest returned for meta.json reads.
let currentManifest: AssetManifest;

beforeEach(() => {
  vi.clearAllMocks();
  currentManifest = makeManifest();
  mockReadFileSync.mockImplementation((p: unknown) => {
    const path = String(p);
    if (path.endsWith('meta.json')) return JSON.stringify(currentManifest);
    return '# shared stub';
  });
  mockExistsSync.mockReturnValue(true);
  mockReadAnalystSignals.mockReturnValue(null);
});

// ---------------------------------------------------------------------------
// writeScript — the per-product generate → parse → save unit
// ---------------------------------------------------------------------------

describe('writeScript', () => {
  it('returns a parsed script keyed to the product tiktokShopId on the happy path', async () => {
    mockCreate.mockResolvedValue(textResponse(VALID_SCRIPT_TEXT));
    const script = await writeScript(makeProduct(), makeManifest());
    expect(script?.productId).toBe('shop-mag-1');
  });

  it('selects the format from the product category', async () => {
    mockCreate.mockResolvedValue(textResponse(VALID_SCRIPT_TEXT));
    const script = await writeScript(makeProduct({ category: 'supplements' }), makeManifest());
    expect(script?.format).toBe('voiceover');
  });

  it('writes the script to output/assets/<id>/script.json', async () => {
    mockCreate.mockResolvedValue(textResponse(VALID_SCRIPT_TEXT));
    await writeScript(makeProduct(), makeManifest());
    const target = mockWriteFileSync.mock.calls.at(-1)?.[0] as string;
    expect(target).toContain('/output/assets/shop-mag-1/script.json');
  });

  it('retries once on an API error and succeeds on the second attempt', async () => {
    mockCreate
      .mockRejectedValueOnce(new Error('529 overloaded'))
      .mockResolvedValueOnce(textResponse(VALID_SCRIPT_TEXT));
    const script = await writeScript(makeProduct(), makeManifest());
    expect(script).not.toBeNull();
    expect(mockCreate).toHaveBeenCalledTimes(2);
  });

  it('returns null and logs a scriptwriter error after exhausting retries on API failure', async () => {
    mockCreate.mockRejectedValue(new Error('529 overloaded'));
    const script = await writeScript(makeProduct(), makeManifest());
    expect(script).toBeNull();
    expect(mockAppendError).toHaveBeenCalledWith(
      expect.objectContaining({ agent: 'scriptwriter', productId: 'shop-mag-1' }),
    );
  });

  it('returns null when the API response carries no text block', async () => {
    mockCreate.mockResolvedValue({ content: [{ type: 'tool_use', id: 'x', name: 'y', input: {} }] });
    const script = await writeScript(makeProduct(), makeManifest());
    expect(script).toBeNull();
    expect(mockWriteFileSync).not.toHaveBeenCalled();
  });

  it('returns null when the model text is not valid script JSON', async () => {
    mockCreate.mockResolvedValue(textResponse('this is not json'));
    const script = await writeScript(makeProduct(), makeManifest());
    expect(script).toBeNull();
    expect(mockAppendError).toHaveBeenCalledWith(
      expect.objectContaining({ agent: 'scriptwriter' }),
    );
  });
});

// ---------------------------------------------------------------------------
// writeAllScripts — the queue-walking orchestration shell
// ---------------------------------------------------------------------------

describe('writeAllScripts', () => {
  it('returns early without loading signals or calling the API when nothing is assets_ready', async () => {
    mockReadProductQueue.mockReturnValue([makeProduct({ status: 'queued' })]);
    await writeAllScripts();
    expect(mockReadAnalystSignals).not.toHaveBeenCalled();
    expect(mockCreate).not.toHaveBeenCalled();
  });

  it('processes only products whose status is assets_ready', async () => {
    mockReadProductQueue.mockReturnValue([
      makeProduct({ id: 'a', tiktokShopId: 'a', status: 'assets_ready' }),
      makeProduct({ id: 'b', tiktokShopId: 'b', status: 'script_ready' }),
    ]);
    mockCreate.mockResolvedValue(textResponse(VALID_SCRIPT_TEXT));
    await writeAllScripts();
    expect(mockCreate).toHaveBeenCalledTimes(1);
  });

  it('marks a product script_failed and never calls the API when its manifest is missing', async () => {
    mockReadProductQueue.mockReturnValue([makeProduct()]);
    mockExistsSync.mockImplementation((p: unknown) => !String(p).endsWith('meta.json'));
    await writeAllScripts();
    expect(mockCreate).not.toHaveBeenCalled();
    expect(lastWrittenProduct('row-1').status).toBe('script_failed');
    expect(mockAppendError).toHaveBeenCalledWith(
      expect.objectContaining({ agent: 'scriptwriter', message: 'Asset manifest not found' }),
    );
  });

  it('marks a product script_failed when fewer than three manifest images exist on disk', async () => {
    mockReadProductQueue.mockReturnValue([makeProduct()]);
    // meta.json exists, but none of the image paths do.
    mockExistsSync.mockImplementation((p: unknown) => String(p).endsWith('meta.json'));
    await writeAllScripts();
    expect(mockCreate).not.toHaveBeenCalled();
    expect(lastWrittenProduct('row-1').status).toBe('script_failed');
    expect(mockAppendError).toHaveBeenCalledWith(
      expect.objectContaining({ message: expect.stringContaining('Asset validation failed') }),
    );
  });

  it('marks a product script_ready after a successful generation', async () => {
    mockReadProductQueue.mockReturnValue([makeProduct()]);
    mockCreate.mockResolvedValue(textResponse(VALID_SCRIPT_TEXT));
    await writeAllScripts();
    expect(lastWrittenProduct('row-1').status).toBe('script_ready');
  });

  it('marks a product script_failed when generation returns null', async () => {
    mockReadProductQueue.mockReturnValue([makeProduct()]);
    mockCreate.mockRejectedValue(new Error('529 overloaded'));
    await writeAllScripts();
    expect(lastWrittenProduct('row-1').status).toBe('script_failed');
  });

  it('increments the script_failed attempt count from prior fail history', async () => {
    mockReadProductQueue.mockReturnValue([
      makeProduct({
        failHistory: [
          { status: 'script_failed', error: 'earlier', timestamp: '2026-07-01T00:00:00.000Z', attempt: 1 },
        ],
      }),
    ]);
    mockCreate.mockRejectedValue(new Error('529 overloaded'));
    await writeAllScripts();
    const written = lastWrittenProduct('row-1');
    expect(written.failHistory?.at(-1)?.attempt).toBe(2);
  });

  it('loads analyst signals exactly once for the whole run', async () => {
    mockReadProductQueue.mockReturnValue([
      makeProduct({ id: 'a', tiktokShopId: 'a' }),
      makeProduct({ id: 'b', tiktokShopId: 'b' }),
    ]);
    mockCreate.mockResolvedValue(textResponse(VALID_SCRIPT_TEXT));
    await writeAllScripts();
    expect(mockReadAnalystSignals).toHaveBeenCalledTimes(1);
  });
});
