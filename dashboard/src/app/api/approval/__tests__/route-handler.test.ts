/**
 * Tests for the approval route handlers themselves (`app/api/approval/route.ts`).
 *
 * The sibling `route.test.ts` covers the `@/lib/approval` helper layer. It does
 * not import this route, so until this file landed nothing executed the handlers:
 * the discriminated-union schema, the 500-video cap, the JSON-body guard, and the
 * mapping from a helper `reason` to an HTTP status — `no_run` becoming 409 and
 * `unknown_ids` becoming 400 exists only here.
 *
 * The helper layer is mocked at the module boundary; no state/ is touched.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

const { mockGetApprovalState, mockApproveVideos, mockCancelPendingApproval } = vi.hoisted(() => ({
  mockGetApprovalState: vi.fn(),
  mockApproveVideos: vi.fn(),
  mockCancelPendingApproval: vi.fn(),
}));

vi.mock('@/lib/approval', () => ({
  getApprovalState: mockGetApprovalState,
  approveVideos: mockApproveVideos,
  cancelPendingApproval: mockCancelPendingApproval,
}));

import { GET, POST, dynamic } from '../route';
import { NextRequest } from 'next/server';

function postRequest(raw: string): NextRequest {
  return new NextRequest('http://localhost/api/approval', {
    method: 'POST',
    body: raw,
    headers: { 'content-type': 'application/json' },
  });
}

function postJson(body: unknown): NextRequest {
  return postRequest(JSON.stringify(body));
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('route module', () => {
  it('is force-dynamic so the gate state is never statically cached', () => {
    expect(dynamic).toBe('force-dynamic');
  });
});

describe('GET', () => {
  it('serializes the helper state verbatim', async () => {
    const state = { run: null, postReady: [], pendingApproval: null };
    mockGetApprovalState.mockReturnValue(state);
    await expect(GET().json()).resolves.toEqual(state);
  });

  it('responds 200', () => {
    mockGetApprovalState.mockReturnValue({});
    expect(GET().status).toBe(200);
  });

  it('responds 500 when the helper throws', () => {
    mockGetApprovalState.mockImplementation(() => {
      throw new Error('unreadable');
    });
    expect(GET().status).toBe(500);
  });

  it('does not leak the underlying error message to the client', async () => {
    mockGetApprovalState.mockImplementation(() => {
      throw new Error("EACCES: permission denied, open '/Users/someone/TT_Auto/state/a.json'");
    });
    await expect(GET().json()).resolves.toEqual({ error: 'Internal server error' });
  });
});

describe('POST validation', () => {
  it('rejects a malformed JSON body with 400', async () => {
    expect((await POST(postRequest('nope'))).status).toBe(400);
  });

  it('rejects an unknown action with 400', async () => {
    expect((await POST(postJson({ action: 'approve_all' }))).status).toBe(400);
  });

  // §1 of the gate design: approval is granular, so an approve with no ids is a
  // client bug, not a no-op — and must never read as "approve everything".
  it('rejects an approve with an empty videoIds array', async () => {
    expect((await POST(postJson({ action: 'approve', videoIds: [] }))).status).toBe(400);
  });

  it('rejects an approve with a missing videoIds array', async () => {
    expect((await POST(postJson({ action: 'approve' }))).status).toBe(400);
  });

  it('rejects an empty-string videoId', async () => {
    expect((await POST(postJson({ action: 'approve', videoIds: [''] }))).status).toBe(400);
  });

  it('accepts exactly 500 videoIds', async () => {
    mockApproveVideos.mockReturnValue({ ok: true, approval: {}, duplicateIds: [] });
    const ids = Array.from({ length: 500 }, (_, i) => `v${i}`);
    expect((await POST(postJson({ action: 'approve', videoIds: ids }))).status).toBe(200);
  });

  it('rejects 501 videoIds', async () => {
    const ids = Array.from({ length: 501 }, (_, i) => `v${i}`);
    expect((await POST(postJson({ action: 'approve', videoIds: ids }))).status).toBe(400);
  });

  it('does not reach the helper layer when validation fails', async () => {
    await POST(postJson({ action: 'approve', videoIds: [] }));
    expect(mockApproveVideos).not.toHaveBeenCalled();
  });
});

describe('POST approve', () => {
  it('forwards the requested ids to the helper unchanged', async () => {
    mockApproveVideos.mockReturnValue({ ok: true, approval: {}, duplicateIds: [] });
    await POST(postJson({ action: 'approve', videoIds: ['a', 'b'] }));
    expect(mockApproveVideos).toHaveBeenCalledWith(['a', 'b']);
  });

  it('returns the approval record and duplicates on success', async () => {
    mockApproveVideos.mockReturnValue({
      ok: true,
      approval: { runId: 'r1', videoIds: ['a'] },
      duplicateIds: ['a'],
    });
    const res = await POST(postJson({ action: 'approve', videoIds: ['a'] }));
    await expect(res.json()).resolves.toEqual({
      ok: true,
      action: 'approve',
      approval: { runId: 'r1', videoIds: ['a'] },
      duplicateIds: ['a'],
    });
  });

  it('maps no_run to 409', async () => {
    mockApproveVideos.mockReturnValue({ ok: false, reason: 'no_run' });
    const res = await POST(postJson({ action: 'approve', videoIds: ['a'] }));
    expect(res.status).toBe(409);
  });

  it('maps unknown_ids to 400', async () => {
    mockApproveVideos.mockReturnValue({ ok: false, reason: 'unknown_ids', unknownIds: ['x'] });
    const res = await POST(postJson({ action: 'approve', videoIds: ['x'] }));
    expect(res.status).toBe(400);
  });

  it('names the unknown ids so the operator can correct them', async () => {
    mockApproveVideos.mockReturnValue({ ok: false, reason: 'unknown_ids', unknownIds: ['x'] });
    const res = await POST(postJson({ action: 'approve', videoIds: ['x'] }));
    await expect(res.json()).resolves.toEqual({ error: 'unknown_ids', unknownIds: ['x'] });
  });

  it('does not cancel while approving', async () => {
    mockApproveVideos.mockReturnValue({ ok: true, approval: {}, duplicateIds: [] });
    await POST(postJson({ action: 'approve', videoIds: ['a'] }));
    expect(mockCancelPendingApproval).not.toHaveBeenCalled();
  });
});

describe('POST cancel', () => {
  it('responds 200', async () => {
    mockCancelPendingApproval.mockReturnValue({ cancelled: true });
    expect((await POST(postJson({ action: 'cancel' }))).status).toBe(200);
  });

  it('reports whether anything was actually cancelled', async () => {
    mockCancelPendingApproval.mockReturnValue({ cancelled: false });
    const res = await POST(postJson({ action: 'cancel' }));
    await expect(res.json()).resolves.toEqual({ ok: true, action: 'cancel', cancelled: false });
  });

  it('ignores a videoIds array sent alongside cancel', async () => {
    mockCancelPendingApproval.mockReturnValue({ cancelled: true });
    await POST(postJson({ action: 'cancel', videoIds: ['a'] }));
    expect(mockApproveVideos).not.toHaveBeenCalled();
  });
});

describe('POST failure handling', () => {
  it('responds 500 when the helper throws', async () => {
    mockApproveVideos.mockImplementation(() => {
      throw new Error('disk full');
    });
    const res = await POST(postJson({ action: 'approve', videoIds: ['a'] }));
    expect(res.status).toBe(500);
  });

  it('does not leak the underlying error message to the client', async () => {
    mockCancelPendingApproval.mockImplementation(() => {
      throw new Error("ENOENT: no such file, open '/Users/someone/TT_Auto/state/gate.json'");
    });
    const res = await POST(postJson({ action: 'cancel' }));
    await expect(res.json()).resolves.toEqual({ error: 'Internal server error' });
  });
});
