/**
 * dead-letter.ts coverage — the dashboard's dead-letter classifier + operator
 * actions. First dedicated test file for this lib module (TD5 matrix-widening).
 *
 * BOUNDARY-MOCK PATTERN:
 *   dead-letter.ts couples the pure classifier (isDeadLetter, private) with
 *   state-file I/O. `fs` is mocked at the system boundary with an in-memory
 *   store keyed by filename, so the exported API (getDeadLetterProducts,
 *   retryDeadLetterProduct, dropDeadLetterProduct) is exercised against real
 *   control flow with zero disk access and zero production change. The classifier
 *   is covered transitively through getDeadLetterProducts. Assertions verify
 *   observable behaviour (returned entries, persisted queue, operator log), not
 *   mock call counts.
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';

// In-memory fs store keyed by basename — hoisted so the mock factory and the
// tests share the same Map.
const { store } = vi.hoisted(() => ({ store: new Map<string, string>() }));

vi.mock('fs', () => {
  const base = (p: unknown): string => String(p).split('/').pop() ?? '';
  return {
    existsSync: (p: unknown): boolean => store.has(base(p)),
    readFileSync: (p: unknown): string => {
      const v = store.get(base(p));
      if (v === undefined) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
      return v;
    },
    writeFileSync: (p: unknown, data: unknown): void => {
      store.set(base(p), String(data));
    },
    mkdirSync: (): undefined => undefined,
  };
});

import {
  getDeadLetterProducts,
  retryDeadLetterProduct,
  dropDeadLetterProduct,
  readProductQueue,
  STAGE_POLICIES,
  FAILED_STATUSES,
  type QueuedProduct,
  type FailRecord,
  type ProductStatus,
} from '../dead-letter';

// ─── Fixtures ─────────────────────────────────────────────────────────────────

function makeFailRecord(overrides: Partial<FailRecord> = {}): FailRecord {
  return {
    status: 'assets_failed',
    error: 'Transient network error',
    timestamp: '2026-07-01T00:00:00.000Z',
    attempt: 1,
    ...overrides,
  };
}

function makeProduct(overrides: Partial<QueuedProduct> = {}): QueuedProduct {
  return {
    id: 'p1',
    productName: 'Magnesium Glycinate',
    tiktokShopId: 'shop-1',
    category: 'supplements',
    status: 'assets_failed',
    failHistory: [],
    ...overrides,
  };
}

function seedQueue(products: QueuedProduct[]): void {
  store.set('product-queue.json', JSON.stringify(products));
}

function readQueueFromStore(): QueuedProduct[] {
  const raw = store.get('product-queue.json');
  return raw ? (JSON.parse(raw) as QueuedProduct[]) : [];
}

beforeEach(() => {
  store.clear();
});

// ─── getDeadLetterProducts — classifier via public API ────────────────────────

describe('getDeadLetterProducts — non-failed statuses', () => {
  it('excludes a product that is not in a *_failed status', () => {
    seedQueue([makeProduct({ status: 'video_ready' })]);
    expect(getDeadLetterProducts()).toEqual([]);
  });

  it('returns an empty array when the queue is missing entirely', () => {
    expect(getDeadLetterProducts()).toEqual([]);
  });
});

describe('getDeadLetterProducts — attempt exhaustion', () => {
  it('excludes a failed product whose stage attempts are below maxAttempts', () => {
    const failHistory = [makeFailRecord(), makeFailRecord()]; // 2 < assets max 3
    seedQueue([makeProduct({ status: 'assets_failed', failHistory })]);
    expect(getDeadLetterProducts()).toEqual([]);
  });

  it('includes a failed product once stage attempts reach maxAttempts', () => {
    const failHistory = [makeFailRecord(), makeFailRecord(), makeFailRecord()]; // 3 === max
    seedQueue([makeProduct({ status: 'assets_failed', failHistory })]);
    const result = getDeadLetterProducts();
    expect(result).toHaveLength(1);
    expect(result[0]!.productId).toBe('p1');
  });

  it('honours the video_failed maxAttempts of 2 at the boundary', () => {
    const failHistory = [
      makeFailRecord({ status: 'video_failed' }),
      makeFailRecord({ status: 'video_failed' }),
    ];
    seedQueue([makeProduct({ status: 'video_failed', failHistory })]);
    expect(getDeadLetterProducts()).toHaveLength(1);
  });

  it('counts attempts per-stage, not across the whole history', () => {
    // 3 assets_failed records but the product is now script_failed with only 1
    // script_failed record — below the script max of 3, so not dead-letter.
    const failHistory = [
      makeFailRecord({ status: 'assets_failed' }),
      makeFailRecord({ status: 'assets_failed' }),
      makeFailRecord({ status: 'assets_failed' }),
      makeFailRecord({ status: 'script_failed', error: 'Model returned no text' }),
    ];
    seedQueue([makeProduct({ status: 'script_failed', failHistory })]);
    expect(getDeadLetterProducts()).toEqual([]);
  });
});

describe('getDeadLetterProducts — structural failures', () => {
  it('includes a product with a structural failure in its latest stage record even below maxAttempts', () => {
    const failHistory = [makeFailRecord({ error: 'Insufficient images' })]; // 1 attempt, structural
    seedQueue([makeProduct({ status: 'assets_failed', failHistory })]);
    expect(getDeadLetterProducts()).toHaveLength(1);
  });

  it('only treats the latest stage record as structural — an earlier structural error does not qualify', () => {
    const failHistory = [
      makeFailRecord({ error: 'Insufficient images' }), // structural, but not latest
      makeFailRecord({ error: 'Transient network error' }), // latest, non-structural
    ];
    seedQueue([makeProduct({ status: 'assets_failed', failHistory })]);
    expect(getDeadLetterProducts()).toEqual([]);
  });
});

describe('getDeadLetterProducts — entry shape', () => {
  it('maps a dead-letter product to its id/name/category with the last 3 failures', () => {
    const failHistory = [
      makeFailRecord({ error: 'err-1' }),
      makeFailRecord({ error: 'err-2' }),
      makeFailRecord({ error: 'err-3' }),
      makeFailRecord({ error: 'err-4' }),
    ];
    seedQueue([makeProduct({ status: 'assets_failed', failHistory })]);
    const entry = getDeadLetterProducts()[0]!;
    expect(entry.name).toBe('Magnesium Glycinate');
    expect(entry.category).toBe('supplements');
    expect(entry.recentFailures).toHaveLength(3);
    expect(entry.recentFailures.map((r) => r.error)).toEqual(['err-2', 'err-3', 'err-4']);
    expect(entry.latestErrorReason).toBe('err-4');
  });
});

// ─── retryDeadLetterProduct ───────────────────────────────────────────────────

describe('retryDeadLetterProduct', () => {
  it('returns not_found when no product matches the id', () => {
    seedQueue([makeProduct({ id: 'other' })]);
    expect(retryDeadLetterProduct('missing')).toEqual({ ok: false, reason: 'not_found' });
  });

  it('returns not_failed_status when the product is not in a *_failed state', () => {
    seedQueue([makeProduct({ id: 'p1', status: 'posted' })]);
    expect(retryDeadLetterProduct('p1')).toEqual({ ok: false, reason: 'not_failed_status' });
  });

  it('resets an assets_failed product to queued with retryCount cleared', () => {
    seedQueue([makeProduct({ id: 'p1', status: 'assets_failed', retryCount: 3 })]);
    expect(retryDeadLetterProduct('p1')).toEqual({ ok: true });
    const persisted = readProductQueue()[0]!;
    expect(persisted.status).toBe('queued');
    expect(persisted.retryCount).toBe(0);
  });

  it('resets to the stage-specific retryableTo state for a script_failed product', () => {
    seedQueue([makeProduct({ id: 'p1', status: 'script_failed' })]);
    retryDeadLetterProduct('p1');
    expect(readProductQueue()[0]!.status).toBe('assets_ready');
  });

  it('matches by tiktokShopId as well as id', () => {
    seedQueue([makeProduct({ id: 'p1', tiktokShopId: 'shop-9', status: 'video_failed' })]);
    expect(retryDeadLetterProduct('shop-9')).toEqual({ ok: true });
    expect(readProductQueue()[0]!.status).toBe('script_ready');
  });

  it('writes an operator retry entry to the error log', () => {
    seedQueue([makeProduct({ id: 'p1', status: 'assets_failed' })]);
    retryDeadLetterProduct('p1');
    const log = JSON.parse(store.get('errors.json') ?? '[]') as Array<Record<string, unknown>>;
    expect(log).toHaveLength(1);
    expect(log[0]!.action).toBe('retry');
    expect(log[0]!.productId).toBe('p1');
  });
});

// ─── dropDeadLetterProduct ────────────────────────────────────────────────────

describe('dropDeadLetterProduct', () => {
  it('returns not_found when no product matches the id', () => {
    seedQueue([makeProduct({ id: 'other' })]);
    expect(dropDeadLetterProduct('missing')).toEqual({ ok: false, reason: 'not_found' });
  });

  it('removes the matched product from the queue', () => {
    seedQueue([makeProduct({ id: 'p1' }), makeProduct({ id: 'p2' })]);
    expect(dropDeadLetterProduct('p1')).toEqual({ ok: true });
    const remaining = readQueueFromStore();
    expect(remaining).toHaveLength(1);
    expect(remaining[0]!.id).toBe('p2');
  });

  it('matches by tiktokShopId as well as id', () => {
    seedQueue([makeProduct({ id: 'p1', tiktokShopId: 'shop-9' })]);
    expect(dropDeadLetterProduct('shop-9')).toEqual({ ok: true });
    expect(readQueueFromStore()).toHaveLength(0);
  });

  it('writes an operator drop entry to the error log', () => {
    seedQueue([makeProduct({ id: 'p1' })]);
    dropDeadLetterProduct('p1');
    const log = JSON.parse(store.get('errors.json') ?? '[]') as Array<Record<string, unknown>>;
    expect(log).toHaveLength(1);
    expect(log[0]!.action).toBe('drop');
  });
});

// ─── Policy table drift guards ────────────────────────────────────────────────

describe('STAGE_POLICIES / FAILED_STATUSES', () => {
  it('lists exactly the three failed statuses', () => {
    expect(FAILED_STATUSES).toEqual(['assets_failed', 'script_failed', 'video_failed']);
  });

  it('maps each failed stage to its retry target and attempt cap', () => {
    expect(STAGE_POLICIES.assets_failed.retryableTo).toBe('queued');
    expect(STAGE_POLICIES.assets_failed.maxAttempts).toBe(3);
    expect(STAGE_POLICIES.script_failed.retryableTo).toBe('assets_ready');
    expect(STAGE_POLICIES.video_failed.retryableTo).toBe('script_ready');
    expect(STAGE_POLICIES.video_failed.maxAttempts).toBe(2);
  });

  it('every retry target is a valid non-failed product status', () => {
    const failed: ProductStatus[] = [...FAILED_STATUSES];
    for (const status of FAILED_STATUSES) {
      expect(failed).not.toContain(STAGE_POLICIES[status].retryableTo);
    }
  });
});
