/**
 * approval.ts coverage — the dashboard's auto-post approval-gate helpers (D2c).
 * Second dashboard lib module brought under test (TD5 matrix-widening), after
 * dead-letter.ts.
 *
 * BOUNDARY-MOCK PATTERN:
 *   approval.ts couples pure gate logic (computeExpiry, isExpired, slugify,
 *   resolveApprovalSelection) with atomic state-file I/O. `fs` is mocked at the
 *   system boundary with an in-memory store keyed by basename — including
 *   renameSync (the write-temp+rename atomic write) and unlinkSync (cancel) — so
 *   the exported API is exercised against real control flow with zero disk access
 *   and zero production change. Assertions verify observable behaviour (returned
 *   records, persisted gate, reported unknown/duplicate ids), not mock call counts.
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
    renameSync: (from: unknown, to: unknown): void => {
      const v = store.get(base(from));
      if (v === undefined) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
      store.set(base(to), v);
      store.delete(base(from));
    },
    unlinkSync: (p: unknown): void => {
      store.delete(base(p));
    },
    mkdirSync: (): undefined => undefined,
  };
});

import {
  computeExpiry,
  isExpired,
  slugify,
  toApprovedVideo,
  resolveApprovalSelection,
  readApprovalGate,
  writeApprovalGate,
  cancelApprovalGate,
  readPostReadyQueue,
  readCurrentRunId,
  getApprovalState,
  approveVideos,
  cancelPendingApproval,
  APPROVAL_FILE,
  APPROVAL_WINDOW_HOURS,
  type Approval,
  type VideoQueueItem,
} from '../approval';

// ─── Fixtures ─────────────────────────────────────────────────────────────────

function makeQueueItem(overrides: Partial<VideoQueueItem> = {}): VideoQueueItem {
  return {
    productId: 'p1',
    productName: 'Magnesium Glycinate',
    videoPath: '/out/p1.mp4',
    caption: 'A calmer night, naturally.',
    hashtags: ['#sleep'],
    productLink: 'https://shop.example/p1',
    suggestedPostTime: '2026-07-01T10:00:00.000Z',
    status: 'post_ready',
    queuedAt: '2026-07-01T00:00:00.000Z',
    ...overrides,
  };
}

function makeApproval(overrides: Partial<Approval> = {}): Approval {
  return {
    runId: 'run-1',
    approvedAt: '2026-07-01T00:00:00.000Z',
    approvedVideos: [{ videoId: 'p1', productSlug: 'magnesium-glycinate', title: 'Magnesium Glycinate' }],
    expiresAt: '2026-07-01T08:00:00.000Z',
    source: 'dashboard',
    ...overrides,
  };
}

function seedQueue(items: VideoQueueItem[]): void {
  store.set('video-queue.json', JSON.stringify(items));
}

function seedRunId(runId: string): void {
  store.set('last-run.json', JSON.stringify({ runId }));
}

function seedGate(approval: Approval): void {
  store.set(APPROVAL_FILE, JSON.stringify(approval));
}

beforeEach(() => {
  store.clear();
});

// ─── computeExpiry ────────────────────────────────────────────────────────────

describe('computeExpiry', () => {
  it('adds the default 8-hour window to approvedAt', () => {
    const expiry = computeExpiry(new Date('2026-07-01T00:00:00.000Z'));
    expect(expiry).toBe('2026-07-01T08:00:00.000Z');
  });

  it('honours a custom window in hours', () => {
    const expiry = computeExpiry(new Date('2026-07-01T00:00:00.000Z'), 2);
    expect(expiry).toBe('2026-07-01T02:00:00.000Z');
  });

  it('uses APPROVAL_WINDOW_HOURS as the documented default', () => {
    expect(APPROVAL_WINDOW_HOURS).toBe(8);
  });
});

// ─── isExpired ────────────────────────────────────────────────────────────────

describe('isExpired', () => {
  it('is false before the expiry instant', () => {
    const approval = makeApproval({ expiresAt: '2026-07-01T08:00:00.000Z' });
    expect(isExpired(approval, new Date('2026-07-01T07:59:59.999Z'))).toBe(false);
  });

  it('is true at the exact expiry instant (boundary counts as expired)', () => {
    const approval = makeApproval({ expiresAt: '2026-07-01T08:00:00.000Z' });
    expect(isExpired(approval, new Date('2026-07-01T08:00:00.000Z'))).toBe(true);
  });

  it('is true after the expiry instant', () => {
    const approval = makeApproval({ expiresAt: '2026-07-01T08:00:00.000Z' });
    expect(isExpired(approval, new Date('2026-07-01T09:00:00.000Z'))).toBe(true);
  });
});

// ─── slugify ──────────────────────────────────────────────────────────────────

describe('slugify', () => {
  it('lower-cases and hyphenates a multi-word name', () => {
    expect(slugify('Magnesium Glycinate')).toBe('magnesium-glycinate');
  });

  it('collapses runs of non-alphanumerics into a single hyphen', () => {
    expect(slugify('Vitamin D3 + K2!!')).toBe('vitamin-d3-k2');
  });

  it('trims leading and trailing separators', () => {
    expect(slugify('  --Focus Blend--  ')).toBe('focus-blend');
  });
});

// ─── toApprovedVideo ──────────────────────────────────────────────────────────

describe('toApprovedVideo', () => {
  it('uses productId as videoId and slugifies the product name', () => {
    const item = makeQueueItem({ productId: 'p9', productName: 'Sea Moss Gel' });
    expect(toApprovedVideo(item)).toEqual({
      videoId: 'p9',
      productSlug: 'sea-moss-gel',
      title: 'Sea Moss Gel',
    });
  });
});

// ─── resolveApprovalSelection ─────────────────────────────────────────────────

describe('resolveApprovalSelection', () => {
  it('resolves requested ids in request order', () => {
    const queue = [makeQueueItem({ productId: 'a' }), makeQueueItem({ productId: 'b' })];
    const result = resolveApprovalSelection(['b', 'a'], queue);
    expect(result.approvedVideos.map((v) => v.videoId)).toEqual(['b', 'a']);
  });

  it('reports an unknown id and omits it from approvedVideos', () => {
    const queue = [makeQueueItem({ productId: 'a' })];
    const result = resolveApprovalSelection(['a', 'ghost'], queue);
    expect(result.unknownIds).toEqual(['ghost']);
  });

  it('dedupes a repeated id and reports it in duplicateIds', () => {
    const queue = [makeQueueItem({ productId: 'a' })];
    const result = resolveApprovalSelection(['a', 'a'], queue);
    expect(result.approvedVideos).toHaveLength(1);
    expect(result.duplicateIds).toEqual(['a']);
  });

  it('returns all-empty arrays for an empty request', () => {
    const result = resolveApprovalSelection([], [makeQueueItem()]);
    expect(result).toEqual({ approvedVideos: [], unknownIds: [], duplicateIds: [] });
  });
});

// ─── readApprovalGate ─────────────────────────────────────────────────────────

describe('readApprovalGate', () => {
  it('returns null when the gate file is absent', () => {
    expect(readApprovalGate()).toBeNull();
  });

  it('returns null when the gate file is malformed JSON', () => {
    store.set(APPROVAL_FILE, '{ not valid json');
    expect(readApprovalGate()).toBeNull();
  });

  it('returns null when the gate file fails schema validation', () => {
    store.set(APPROVAL_FILE, JSON.stringify({ runId: 'run-1', source: 'dashboard' }));
    expect(readApprovalGate()).toBeNull();
  });

  it('returns null when source is not an allowed enum value', () => {
    seedGate(makeApproval({ source: 'api' as Approval['source'] }));
    expect(readApprovalGate()).toBeNull();
  });

  it('returns the parsed approval when the gate file is valid', () => {
    seedGate(makeApproval());
    expect(readApprovalGate()?.runId).toBe('run-1');
  });
});

// ─── writeApprovalGate ────────────────────────────────────────────────────────

describe('writeApprovalGate', () => {
  it('returns a record with the computed expiresAt from approvedAt', () => {
    const approval = writeApprovalGate({
      runId: 'run-1',
      approvedVideos: [{ videoId: 'p1', productSlug: 'mag', title: 'Mag' }],
      source: 'dashboard',
      approvedAt: new Date('2026-07-01T00:00:00.000Z'),
    });
    expect(approval.expiresAt).toBe('2026-07-01T08:00:00.000Z');
  });

  it('persists a gate that readApprovalGate can read back (atomic rename)', () => {
    writeApprovalGate({
      runId: 'run-7',
      approvedVideos: [{ videoId: 'p1', productSlug: 'mag', title: 'Mag' }],
      source: 'cli',
      approvedAt: new Date('2026-07-01T00:00:00.000Z'),
    });
    expect(readApprovalGate()?.runId).toBe('run-7');
  });

  it('leaves no leftover temp file after the atomic write', () => {
    writeApprovalGate({
      runId: 'run-1',
      approvedVideos: [{ videoId: 'p1', productSlug: 'mag', title: 'Mag' }],
      source: 'dashboard',
      approvedAt: new Date('2026-07-01T00:00:00.000Z'),
    });
    expect(store.has(`${APPROVAL_FILE}.tmp`)).toBe(false);
  });

  it('throws when the constructed record is schema-invalid (blank runId)', () => {
    expect(() =>
      writeApprovalGate({
        runId: '',
        approvedVideos: [],
        source: 'dashboard',
        approvedAt: new Date('2026-07-01T00:00:00.000Z'),
      }),
    ).toThrow();
  });
});

// ─── cancelApprovalGate ───────────────────────────────────────────────────────

describe('cancelApprovalGate', () => {
  it('returns false when no gate file exists (idempotent)', () => {
    expect(cancelApprovalGate()).toBe(false);
  });

  it('removes an existing gate and returns true', () => {
    seedGate(makeApproval());
    expect(cancelApprovalGate()).toBe(true);
    expect(readApprovalGate()).toBeNull();
  });
});

// ─── readPostReadyQueue / readCurrentRunId ────────────────────────────────────

describe('readPostReadyQueue', () => {
  it('returns an empty array when the queue file is absent', () => {
    expect(readPostReadyQueue()).toEqual([]);
  });

  it('includes only items in post_ready status', () => {
    seedQueue([
      makeQueueItem({ productId: 'a', status: 'post_ready' }),
      makeQueueItem({ productId: 'b', status: 'video_ready' as VideoQueueItem['status'] }),
    ]);
    expect(readPostReadyQueue().map((v) => v.productId)).toEqual(['a']);
  });
});

describe('readCurrentRunId', () => {
  it('returns null when no run has been recorded', () => {
    expect(readCurrentRunId()).toBeNull();
  });

  it('returns the recorded runId', () => {
    seedRunId('run-42');
    expect(readCurrentRunId()).toBe('run-42');
  });
});

// ─── getApprovalState ─────────────────────────────────────────────────────────

describe('getApprovalState', () => {
  it('reports null run, empty queue, and null approval on a cold state dir', () => {
    expect(getApprovalState()).toEqual({ runId: null, postReady: [], approval: null });
  });

  it('marks a pending approval as not expired before its window closes', () => {
    seedGate(makeApproval({ expiresAt: '2026-07-01T08:00:00.000Z' }));
    const state = getApprovalState(new Date('2026-07-01T04:00:00.000Z'));
    expect(state.approval?.expired).toBe(false);
  });

  it('marks a pending approval as expired past its window', () => {
    seedGate(makeApproval({ expiresAt: '2026-07-01T08:00:00.000Z' }));
    const state = getApprovalState(new Date('2026-07-01T09:00:00.000Z'));
    expect(state.approval?.expired).toBe(true);
  });
});

// ─── approveVideos ────────────────────────────────────────────────────────────

describe('approveVideos', () => {
  it('refuses with no_run when no run is recorded', () => {
    seedQueue([makeQueueItem({ productId: 'p1' })]);
    expect(approveVideos(['p1'])).toEqual({ ok: false, reason: 'no_run' });
  });

  it('refuses a partial approval when any requested id is unknown', () => {
    seedRunId('run-1');
    seedQueue([makeQueueItem({ productId: 'p1' })]);
    expect(approveVideos(['p1', 'ghost'])).toEqual({
      ok: false,
      reason: 'unknown_ids',
      unknownIds: ['ghost'],
    });
  });

  it('writes no gate file when the approval is refused for unknown ids', () => {
    seedRunId('run-1');
    seedQueue([makeQueueItem({ productId: 'p1' })]);
    approveVideos(['ghost']);
    expect(readApprovalGate()).toBeNull();
  });

  it('approves the requested videos and persists a readable gate', () => {
    seedRunId('run-1');
    seedQueue([makeQueueItem({ productId: 'p1' })]);
    const result = approveVideos(['p1']);
    expect(result.ok).toBe(true);
    expect(readApprovalGate()?.runId).toBe('run-1');
  });

  it('reports deduped duplicate ids on a successful approval', () => {
    seedRunId('run-1');
    seedQueue([makeQueueItem({ productId: 'p1' })]);
    const result = approveVideos(['p1', 'p1']);
    expect(result).toMatchObject({ ok: true, duplicateIds: ['p1'] });
  });

  it('stamps the written gate with source dashboard', () => {
    seedRunId('run-1');
    seedQueue([makeQueueItem({ productId: 'p1' })]);
    approveVideos(['p1']);
    expect(readApprovalGate()?.source).toBe('dashboard');
  });
});

// ─── cancelPendingApproval ────────────────────────────────────────────────────

describe('cancelPendingApproval', () => {
  it('reports cancelled=false when nothing was pending', () => {
    expect(cancelPendingApproval()).toEqual({ ok: true, cancelled: false });
  });

  it('reports cancelled=true when a pending gate is removed', () => {
    seedGate(makeApproval());
    expect(cancelPendingApproval()).toEqual({ ok: true, cancelled: true });
  });
});
