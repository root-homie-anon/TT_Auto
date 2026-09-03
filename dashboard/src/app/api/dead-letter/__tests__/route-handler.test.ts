/**
 * Tests for the dead-letter route handlers themselves (`app/api/dead-letter/route.ts`).
 *
 * The sibling `route.test.ts` covers the `@/lib/dead-letter` helper layer. It does
 * not import this route, so until this file landed nothing executed the handlers:
 * the zod schema, the JSON-body guard, and — the part that only exists here — the
 * mapping from a helper's `reason` string to an HTTP status. `not_found` becoming
 * 404 and `not_retryable` becoming 409 is a route decision, not a helper one.
 *
 * The helper layer is mocked at the module boundary; no state/ is touched.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

const { mockGetDeadLetterProducts, mockRetryDeadLetterProduct, mockDropDeadLetterProduct } =
  vi.hoisted(() => ({
    mockGetDeadLetterProducts: vi.fn(),
    mockRetryDeadLetterProduct: vi.fn(),
    mockDropDeadLetterProduct: vi.fn(),
  }));

vi.mock('@/lib/dead-letter', () => ({
  getDeadLetterProducts: mockGetDeadLetterProducts,
  retryDeadLetterProduct: mockRetryDeadLetterProduct,
  dropDeadLetterProduct: mockDropDeadLetterProduct,
}));

import { GET, POST, dynamic } from '../route';
import { NextRequest } from 'next/server';

/** Builds a POST NextRequest carrying `raw` as its body verbatim. */
function postRequest(raw: string): NextRequest {
  return new NextRequest('http://localhost/api/dead-letter', {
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
  it('is force-dynamic so operator state is never statically cached', () => {
    expect(dynamic).toBe('force-dynamic');
  });
});

describe('GET', () => {
  it('responds 200 with the queue under a deadLetter key', async () => {
    mockGetDeadLetterProducts.mockReturnValue([{ productId: 'p1' }]);
    const res = GET();
    await expect(res.json()).resolves.toEqual({ deadLetter: [{ productId: 'p1' }] });
  });

  it('responds 200 for an empty queue rather than 404', () => {
    mockGetDeadLetterProducts.mockReturnValue([]);
    expect(GET().status).toBe(200);
  });

  it('responds 500 when the helper throws', () => {
    mockGetDeadLetterProducts.mockImplementation(() => {
      throw new Error('state/ unreadable');
    });
    expect(GET().status).toBe(500);
  });

  // The dashboard is documented as unauthenticated (SEC2), so a raw fs message
  // would hand an anonymous caller the server's absolute directory layout.
  it('does not leak the underlying error message to the client', async () => {
    mockGetDeadLetterProducts.mockImplementation(() => {
      throw new Error("EACCES: permission denied, open '/Users/someone/TT_Auto/state/x.json'");
    });
    await expect(GET().json()).resolves.toEqual({ error: 'Internal server error' });
  });
});

describe('POST validation', () => {
  it('rejects a malformed JSON body with 400', async () => {
    const res = await POST(postRequest('{not json'));
    expect(res.status).toBe(400);
  });

  it('names the malformed body in the error', async () => {
    const res = await POST(postRequest('{not json'));
    await expect(res.json()).resolves.toMatchObject({ error: 'Invalid JSON body' });
  });

  it('rejects an unknown action with 400', async () => {
    const res = await POST(postJson({ productId: 'p1', action: 'delete' }));
    expect(res.status).toBe(400);
  });

  it('rejects an empty productId with 400', async () => {
    const res = await POST(postJson({ productId: '', action: 'retry' }));
    expect(res.status).toBe(400);
  });

  it('rejects a missing productId with 400', async () => {
    const res = await POST(postJson({ action: 'retry' }));
    expect(res.status).toBe(400);
  });

  it('does not reach the helper layer when validation fails', async () => {
    await POST(postJson({ action: 'retry' }));
    expect(mockRetryDeadLetterProduct).not.toHaveBeenCalled();
  });

  // productId is an unconstrained string by design — it is matched against queue
  // ids, never joined into a path. This pins that it stays a lookup key.
  it('passes a traversal-shaped productId through as an opaque lookup key', async () => {
    mockRetryDeadLetterProduct.mockReturnValue({ ok: false, reason: 'not_found' });
    await POST(postJson({ productId: '../../etc/passwd', action: 'retry' }));
    expect(mockRetryDeadLetterProduct).toHaveBeenCalledWith('../../etc/passwd');
  });

  it('answers 404 for a traversal-shaped productId rather than reading anything', async () => {
    mockRetryDeadLetterProduct.mockReturnValue({ ok: false, reason: 'not_found' });
    const res = await POST(postJson({ productId: '../../etc/passwd', action: 'retry' }));
    expect(res.status).toBe(404);
  });
});

describe('POST retry', () => {
  it('responds 200 on a successful retry', async () => {
    mockRetryDeadLetterProduct.mockReturnValue({ ok: true });
    const res = await POST(postJson({ productId: 'p1', action: 'retry' }));
    expect(res.status).toBe(200);
  });

  it('echoes the action and productId back on success', async () => {
    mockRetryDeadLetterProduct.mockReturnValue({ ok: true });
    const res = await POST(postJson({ productId: 'p1', action: 'retry' }));
    await expect(res.json()).resolves.toEqual({ ok: true, action: 'retry', productId: 'p1' });
  });

  it('maps a not_found reason to 404', async () => {
    mockRetryDeadLetterProduct.mockReturnValue({ ok: false, reason: 'not_found' });
    const res = await POST(postJson({ productId: 'gone', action: 'retry' }));
    expect(res.status).toBe(404);
  });

  it('maps any other refusal to 409', async () => {
    mockRetryDeadLetterProduct.mockReturnValue({ ok: false, reason: 'not_retryable' });
    const res = await POST(postJson({ productId: 'p1', action: 'retry' }));
    expect(res.status).toBe(409);
  });

  it('returns the refusal reason as the error code', async () => {
    mockRetryDeadLetterProduct.mockReturnValue({ ok: false, reason: 'not_retryable' });
    const res = await POST(postJson({ productId: 'p1', action: 'retry' }));
    await expect(res.json()).resolves.toEqual({ error: 'not_retryable' });
  });

  it('does not call the drop helper', async () => {
    mockRetryDeadLetterProduct.mockReturnValue({ ok: true });
    await POST(postJson({ productId: 'p1', action: 'retry' }));
    expect(mockDropDeadLetterProduct).not.toHaveBeenCalled();
  });
});

describe('POST drop', () => {
  it('responds 200 on a successful drop', async () => {
    mockDropDeadLetterProduct.mockReturnValue({ ok: true });
    const res = await POST(postJson({ productId: 'p1', action: 'drop' }));
    expect(res.status).toBe(200);
  });

  it('echoes the action and productId back on success', async () => {
    mockDropDeadLetterProduct.mockReturnValue({ ok: true });
    const res = await POST(postJson({ productId: 'p1', action: 'drop' }));
    await expect(res.json()).resolves.toEqual({ ok: true, action: 'drop', productId: 'p1' });
  });

  it('maps a refused drop to 404', async () => {
    mockDropDeadLetterProduct.mockReturnValue({ ok: false, reason: 'not_found' });
    const res = await POST(postJson({ productId: 'gone', action: 'drop' }));
    expect(res.status).toBe(404);
  });

  it('does not call the retry helper', async () => {
    mockDropDeadLetterProduct.mockReturnValue({ ok: true });
    await POST(postJson({ productId: 'p1', action: 'drop' }));
    expect(mockRetryDeadLetterProduct).not.toHaveBeenCalled();
  });
});

describe('POST failure handling', () => {
  it('responds 500 when the helper throws', async () => {
    mockRetryDeadLetterProduct.mockImplementation(() => {
      throw new Error('disk full');
    });
    const res = await POST(postJson({ productId: 'p1', action: 'retry' }));
    expect(res.status).toBe(500);
  });

  it('does not leak the underlying error message to the client', async () => {
    mockDropDeadLetterProduct.mockImplementation(() => {
      throw new Error("ENOENT: no such file, open '/Users/someone/TT_Auto/state/queue.json'");
    });
    const res = await POST(postJson({ productId: 'p1', action: 'drop' }));
    await expect(res.json()).resolves.toEqual({ error: 'Internal server error' });
  });
});
