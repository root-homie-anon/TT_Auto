/**
 * Tests for the approval route helper layer (approval.ts).
 *
 * We test through the helper functions directly. This file does NOT import the
 * route — the handlers own the discriminated-union schema, the 500-id cap and
 * the reason-to-status mapping, none of which a helper assertion executes; those
 * live in `route-handler.test.ts` beside this one. The filesystem is
 * mocked via vi.hoisted with a path-aware in-memory fake keyed by basename, so
 * the multi-file read → resolve → atomic-write flow runs faithfully without
 * touching a real state/ directory.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { z } from 'zod';

// ─── Hoist fs mocks before any imports ────────────────────────────────────────

const {
  mockReadFileSync,
  mockWriteFileSync,
  mockExistsSync,
  mockMkdirSync,
  mockRenameSync,
  mockUnlinkSync,
} = vi.hoisted(() => ({
  mockReadFileSync: vi.fn(),
  mockWriteFileSync: vi.fn(),
  mockExistsSync: vi.fn(),
  mockMkdirSync: vi.fn(),
  mockRenameSync: vi.fn(),
  mockUnlinkSync: vi.fn(),
}));

vi.mock('fs', () => ({
  readFileSync: mockReadFileSync,
  writeFileSync: mockWriteFileSync,
  existsSync: mockExistsSync,
  mkdirSync: mockMkdirSync,
  renameSync: mockRenameSync,
  unlinkSync: mockUnlinkSync,
}));

import type { VideoQueueItem, Approval } from '@/lib/approval';
import {
  getApprovalState,
  approveVideos,
  cancelPendingApproval,
  writeApprovalGate,
  resolveApprovalSelection,
  slugify,
  toApprovedVideo,
  computeExpiry,
  isExpired,
  APPROVAL_FILE,
  APPROVAL_WINDOW_HOURS,
} from '@/lib/approval';

// ─── In-memory fs harness (keyed by basename) ─────────────────────────────────

const FILES = new Map<string, string>();

function baseOf(p: unknown): string {
  const s = String(p);
  return s.slice(s.lastIndexOf('/') + 1);
}

beforeEach(() => {
  vi.clearAllMocks();
  FILES.clear();

  mockMkdirSync.mockReturnValue(undefined);
  mockExistsSync.mockImplementation((p: unknown) => {
    const s = String(p);
    if (s.endsWith('/state')) return true; // STATE_DIR always exists
    return FILES.has(baseOf(s));
  });
  mockReadFileSync.mockImplementation((p: unknown) => {
    const b = baseOf(p);
    if (FILES.has(b)) return FILES.get(b)!;
    throw new Error(`ENOENT: ${b}`);
  });
  mockWriteFileSync.mockImplementation((p: unknown, data: unknown) => {
    FILES.set(baseOf(p), String(data));
  });
  mockRenameSync.mockImplementation((from: unknown, to: unknown) => {
    FILES.set(baseOf(to), FILES.get(baseOf(from))!);
    FILES.delete(baseOf(from));
  });
  mockUnlinkSync.mockImplementation((p: unknown) => {
    FILES.delete(baseOf(p));
  });
});

// ─── Fixtures ─────────────────────────────────────────────────────────────────

function makeQueueItem(overrides: Partial<VideoQueueItem> & { productId: string }): VideoQueueItem {
  return {
    productName: 'Magnesium Glycinate',
    videoPath: 'output/2026-06-23/prod.mp4',
    caption: 'cap',
    hashtags: ['#health'],
    productLink: 'https://shop/x',
    suggestedPostTime: '2026-06-23T18:00:00.000Z',
    status: 'post_ready',
    queuedAt: '2026-06-23T12:00:00.000Z',
    ...overrides,
  };
}

function seedRun(runId: string): void {
  FILES.set('last-run.json', JSON.stringify({ runId, timestamp: '2026-06-23T12:00:00.000Z' }));
}

function seedQueue(items: VideoQueueItem[]): void {
  FILES.set('video-queue.json', JSON.stringify(items));
}

function seedGate(approval: Approval): void {
  FILES.set(APPROVAL_FILE, JSON.stringify(approval));
}

// ─── getApprovalState (GET) ───────────────────────────────────────────────────

describe('getApprovalState', () => {
  it('returns nulls and empties when no run, no queue, no gate', () => {
    const state = getApprovalState(new Date('2026-06-23T15:00:00.000Z'));
    expect(state).toEqual({ runId: null, postReady: [], approval: null });
  });

  it('returns the current runId from last-run.json', () => {
    seedRun('run-abc');
    expect(getApprovalState().runId).toBe('run-abc');
  });

  it('returns only post_ready queue items', () => {
    seedQueue([
      makeQueueItem({ productId: 'p1' }),
      { ...makeQueueItem({ productId: 'p2' }), status: 'posted' as VideoQueueItem['status'] },
    ]);
    const state = getApprovalState();
    expect(state.postReady.map((v) => v.productId)).toEqual(['p1']);
  });

  it('marks a pending approval not expired when now is before expiresAt', () => {
    const approvedAt = new Date('2026-06-23T10:00:00.000Z');
    seedGate(writeApprovalGate({ runId: 'r', approvedVideos: [], source: 'cli', approvedAt }));
    const state = getApprovalState(new Date('2026-06-23T12:00:00.000Z')); // +2h, window 8h
    expect(state.approval?.expired).toBe(false);
  });

  it('marks a pending approval expired when now is past expiresAt', () => {
    const approvedAt = new Date('2026-06-23T10:00:00.000Z');
    seedGate(writeApprovalGate({ runId: 'r', approvedVideos: [], source: 'cli', approvedAt }));
    const state = getApprovalState(new Date('2026-06-23T18:30:00.000Z')); // +8.5h
    expect(state.approval?.expired).toBe(true);
  });

  it('treats a malformed gate file as no approval', () => {
    FILES.set(APPROVAL_FILE, '{ not json');
    expect(getApprovalState().approval).toBeNull();
  });

  it('treats a schema-invalid gate file as no approval', () => {
    FILES.set(APPROVAL_FILE, JSON.stringify({ runId: '', approvedVideos: [] }));
    expect(getApprovalState().approval).toBeNull();
  });
});

// ─── approveVideos (POST approve) ─────────────────────────────────────────────

describe('approveVideos', () => {
  it('writes a dashboard-sourced gate for the resolved videos', () => {
    seedRun('run-1');
    seedQueue([makeQueueItem({ productId: 'p1', productName: 'Magnesium Glycinate' })]);

    const result = approveVideos(['p1']);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.approval.source).toBe('dashboard');
    expect(result.approval.runId).toBe('run-1');
    expect(result.approval.approvedVideos).toEqual([
      { videoId: 'p1', productSlug: 'magnesium-glycinate', title: 'Magnesium Glycinate' },
    ]);
  });

  it('persists the gate to the canonical approval file', () => {
    seedRun('run-1');
    seedQueue([makeQueueItem({ productId: 'p1' })]);

    approveVideos(['p1']);

    expect(FILES.has(APPROVAL_FILE)).toBe(true);
  });

  it('returns no_run when last-run.json has no runId', () => {
    seedQueue([makeQueueItem({ productId: 'p1' })]);
    const result = approveVideos(['p1']);
    expect(result).toEqual({ ok: false, reason: 'no_run' });
  });

  it('refuses a partial approval when any id is unknown and writes nothing', () => {
    seedRun('run-1');
    seedQueue([makeQueueItem({ productId: 'p1' })]);

    const result = approveVideos(['p1', 'ghost']);

    expect(result).toEqual({ ok: false, reason: 'unknown_ids', unknownIds: ['ghost'] });
    expect(FILES.has(APPROVAL_FILE)).toBe(false);
  });

  it('dedupes a repeated id and reports it in duplicateIds', () => {
    seedRun('run-1');
    seedQueue([makeQueueItem({ productId: 'p1' })]);

    const result = approveVideos(['p1', 'p1']);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.approval.approvedVideos).toHaveLength(1);
    expect(result.duplicateIds).toEqual(['p1']);
  });
});

// ─── cancelPendingApproval (POST cancel) ──────────────────────────────────────

describe('cancelPendingApproval', () => {
  it('removes an existing gate file and reports cancelled true', () => {
    seedGate(writeApprovalGate({ runId: 'r', approvedVideos: [], source: 'dashboard' }));
    const result = cancelPendingApproval();
    expect(result).toEqual({ ok: true, cancelled: true });
    expect(FILES.has(APPROVAL_FILE)).toBe(false);
  });

  it('reports cancelled false when no gate exists (idempotent)', () => {
    expect(cancelPendingApproval()).toEqual({ ok: true, cancelled: false });
  });
});

// ─── Gate math (writeApprovalGate / computeExpiry / isExpired) ─────────────────

describe('gate expiry math', () => {
  it('computes expiresAt at approvedAt + window hours', () => {
    const approvedAt = new Date('2026-06-23T10:00:00.000Z');
    expect(computeExpiry(approvedAt)).toBe('2026-06-23T18:00:00.000Z'); // +8h
  });

  it('writeApprovalGate stamps expiresAt the window past approvedAt', () => {
    const approvedAt = new Date('2026-06-23T10:00:00.000Z');
    const approval = writeApprovalGate({ runId: 'r', approvedVideos: [], source: 'cli', approvedAt });
    expect(approval.expiresAt).toBe(computeExpiry(approvedAt, APPROVAL_WINDOW_HOURS));
  });

  it('isExpired counts the exact expiry instant as expired (boundary)', () => {
    const approvedAt = new Date('2026-06-23T10:00:00.000Z');
    const approval = writeApprovalGate({ runId: 'r', approvedVideos: [], source: 'cli', approvedAt });
    expect(isExpired(approval, new Date(approval.expiresAt))).toBe(true);
  });

  it('writeApprovalGate throws on a blank runId (caller bug)', () => {
    expect(() => writeApprovalGate({ runId: '', approvedVideos: [], source: 'cli' })).toThrow();
  });
});

// ─── Selection logic (mirror of approve-cli) ──────────────────────────────────

describe('resolveApprovalSelection', () => {
  it('resolves requested ids in request order', () => {
    const queue = [makeQueueItem({ productId: 'a' }), makeQueueItem({ productId: 'b' })];
    const { approvedVideos } = resolveApprovalSelection(['b', 'a'], queue);
    expect(approvedVideos.map((v) => v.videoId)).toEqual(['b', 'a']);
  });

  it('reports unknown ids without dropping them silently', () => {
    const queue = [makeQueueItem({ productId: 'a' })];
    const { unknownIds } = resolveApprovalSelection(['a', 'x'], queue);
    expect(unknownIds).toEqual(['x']);
  });

  it('dedupes repeats and reports them', () => {
    const queue = [makeQueueItem({ productId: 'a' })];
    const { approvedVideos, duplicateIds } = resolveApprovalSelection(['a', 'a'], queue);
    expect(approvedVideos).toHaveLength(1);
    expect(duplicateIds).toEqual(['a']);
  });
});

describe('slugify / toApprovedVideo', () => {
  it('slugifies a product name to kebab-case', () => {
    expect(slugify('  Vital Proteins Collagen!! ')).toBe('vital-proteins-collagen');
  });

  it('maps a queue item with videoId = productId and derived slug/title', () => {
    const item = makeQueueItem({ productId: 'prod-9', productName: 'Sleep Gummies' });
    expect(toApprovedVideo(item)).toEqual({
      videoId: 'prod-9',
      productSlug: 'sleep-gummies',
      title: 'Sleep Gummies',
    });
  });
});

// ─── Route-level zod contract ─────────────────────────────────────────────────

describe('POST body validation — zod schema contract', () => {
  const Schema = z.discriminatedUnion('action', [
    z.object({ action: z.literal('approve'), videoIds: z.array(z.string().min(1)).min(1).max(500) }),
    z.object({ action: z.literal('cancel') }),
  ]);

  it('accepts a valid approve body', () => {
    expect(Schema.safeParse({ action: 'approve', videoIds: ['p1'] }).success).toBe(true);
  });

  it('rejects an approve body with empty videoIds', () => {
    expect(Schema.safeParse({ action: 'approve', videoIds: [] }).success).toBe(false);
  });

  it('rejects an approve body missing videoIds', () => {
    expect(Schema.safeParse({ action: 'approve' }).success).toBe(false);
  });

  it('accepts a cancel body with no videoIds', () => {
    expect(Schema.safeParse({ action: 'cancel' }).success).toBe(true);
  });

  it('rejects an unknown action', () => {
    expect(Schema.safeParse({ action: 'delete' }).success).toBe(false);
  });

  it('rejects an approve body over the 500-id cap', () => {
    const videoIds = Array.from({ length: 501 }, (_, i) => `p${i}`);
    expect(Schema.safeParse({ action: 'approve', videoIds }).success).toBe(false);
  });
});
