/**
 * Tests for the pipeline route (app/api/pipeline/route.ts).
 *
 * Unlike the dead-letter/approval routes (which carry a helper layer covered
 * directly), the pipeline GET is a thin read-only delegate: it calls
 * getAllState() and serializes the result. state-reader is covered by its own
 * suite, so here we pin the route's own contract — it delegates to getAllState,
 * returns a 200 NextResponse whose JSON body is exactly the aggregator output,
 * and is marked force-dynamic so Next never statically caches live pipeline
 * state. getAllState is mocked at the module boundary; no state/ is touched.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

// ─── Hoist the state-reader mock before the route imports it ──────────────────

const { mockGetAllState } = vi.hoisted(() => ({
  mockGetAllState: vi.fn(),
}));

vi.mock('@/lib/state-reader', () => ({
  getAllState: mockGetAllState,
}));

import { GET, dynamic } from '../route';

// ─── Fixtures ─────────────────────────────────────────────────────────────────

function makeState(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    lastRun: { runId: 'run-1', timestamp: '2026-07-15T10:00:00.000Z' },
    productQueue: [],
    videoQueue: [],
    posted: [],
    errors: [],
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

// ─── Route contract ───────────────────────────────────────────────────────────

describe('pipeline GET', () => {
  it('is exported as a force-dynamic route so live state is never statically cached', () => {
    expect(dynamic).toBe('force-dynamic');
  });

  it('delegates to getAllState exactly once', () => {
    mockGetAllState.mockReturnValue(makeState());
    GET();
    expect(mockGetAllState).toHaveBeenCalledTimes(1);
  });

  it('responds with HTTP 200', () => {
    mockGetAllState.mockReturnValue(makeState());
    const res = GET();
    expect(res.status).toBe(200);
  });

  it('serializes the aggregator output verbatim as the JSON body', async () => {
    const state = makeState({ videoQueue: [{ productId: 'p1', status: 'post_ready' }] });
    mockGetAllState.mockReturnValue(state);
    const res = GET();
    await expect(res.json()).resolves.toEqual(state);
  });

  it('passes through an empty aggregator result without adding fields', async () => {
    mockGetAllState.mockReturnValue({});
    const res = GET();
    await expect(res.json()).resolves.toEqual({});
  });
});
