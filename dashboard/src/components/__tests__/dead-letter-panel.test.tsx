/**
 * @vitest-environment jsdom
 *
 * The dead-letter panel is the operator's only mutation surface for a stuck
 * product. `dashboard/src/lib/dead-letter.ts` and the `/api/dead-letter` route
 * are both covered, but nothing has ever exercised the wiring between them and
 * the two buttons an operator actually presses.
 */

import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DeadLetterEntry } from '@/lib/dead-letter';
import { DeadLetterPanel } from '@/components/dead-letter-panel';

function entry(overrides: Partial<DeadLetterEntry> = {}): DeadLetterEntry {
  return {
    productId: 'prod-1',
    category: 'Supplements',
    name: 'Magnesium Glycinate 400mg',
    latestErrorReason: 'Insufficient images',
    recentFailures: [
      {
        status: 'assets_failed',
        error: 'Insufficient images',
        timestamp: '2026-08-30T12:00:00.000Z',
        attempt: 3,
      },
    ],
    ...overrides,
  };
}

/** Resolves the GET, then hands each later call to the queued responses. */
function mockFetch(...responses: Array<Partial<Response>>) {
  const fetchMock = vi.fn();
  for (const res of responses) fetchMock.mockResolvedValueOnce(res);
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

function listResponse(entries: DeadLetterEntry[]): Partial<Response> {
  return { ok: true, status: 200, json: async () => ({ deadLetter: entries }) };
}

beforeEach(() => {
  vi.unstubAllGlobals();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('DeadLetterPanel', () => {
  it('shows a loading message before the queue arrives', () => {
    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(() => {})));

    render(<DeadLetterPanel />);

    expect(screen.getByText('Loading dead-letter queue…')).toBeDefined();
  });

  it('requests the queue uncached so a retried product disappears on reload', async () => {
    const fetchMock = mockFetch(listResponse([]));

    render(<DeadLetterPanel />);

    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(fetchMock).toHaveBeenCalledWith('/api/dead-letter', { cache: 'no-store' });
  });

  it('explains the empty queue rather than rendering a bare panel', async () => {
    mockFetch(listResponse([]));

    render(<DeadLetterPanel />);

    expect(
      await screen.findByText(
        'No products have exhausted their retries — the dead-letter queue is empty.',
      ),
    ).toBeDefined();
  });

  it('omits the stuck-count badge when the queue is empty', async () => {
    mockFetch(listResponse([]));

    render(<DeadLetterPanel />);

    await screen.findByText(/dead-letter queue is empty/);
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('counts the stuck products in the header badge', async () => {
    mockFetch(listResponse([entry(), entry({ productId: 'prod-2', name: 'Creatine' })]));

    render(<DeadLetterPanel />);

    expect((await screen.findByRole('status')).textContent).toBe('2 stuck');
  });

  it('renders every entry in the queue, not just the first', async () => {
    mockFetch(listResponse([entry(), entry({ productId: 'prod-2', name: 'Creatine' })]));

    render(<DeadLetterPanel />);

    expect(await screen.findByText('Creatine')).toBeDefined();
  });

  it('surfaces the latest error reason for an entry', async () => {
    mockFetch(listResponse([entry({ latestErrorReason: 'ffmpeg exited 1' })]));

    render(<DeadLetterPanel />);

    expect(await screen.findByText('ffmpeg exited 1')).toBeDefined();
  });

  it('lists every recent failure attempt, not just the latest', async () => {
    mockFetch(
      listResponse([
        entry({
          recentFailures: [
            {
              status: 'assets_failed',
              error: 'first',
              timestamp: '2026-08-28T12:00:00.000Z',
              attempt: 1,
            },
            {
              status: 'assets_failed',
              error: 'second',
              timestamp: '2026-08-29T12:00:00.000Z',
              attempt: 2,
            },
          ],
        }),
      ]),
    );

    render(<DeadLetterPanel />);

    expect(await screen.findByText('first')).toBeDefined();
  });

  it('reports a failed load instead of showing an empty queue', async () => {
    mockFetch({ ok: false, status: 500, json: async () => ({}) });

    render(<DeadLetterPanel />);

    expect(await screen.findByRole('alert')).toBeDefined();
  });

  it('names the status code in the load-failure message', async () => {
    mockFetch({ ok: false, status: 503, json: async () => ({}) });

    render(<DeadLetterPanel />);

    expect((await screen.findByRole('alert')).textContent).toBe(
      'Failed to load dead-letter queue (503)',
    );
  });

  it('re-requests the queue when the load-failure retry button is pressed', async () => {
    mockFetch({ ok: false, status: 500, json: async () => ({}) }, listResponse([entry()]));

    render(<DeadLetterPanel />);
    fireEvent.click(await screen.findByRole('button', { name: 'Retry' }));

    expect(await screen.findByText('Magnesium Glycinate 400mg')).toBeDefined();
  });

  it('posts a retry action for the pressed entry', async () => {
    const fetchMock = mockFetch(
      listResponse([entry()]),
      { ok: true, status: 200, json: async () => ({}) },
      listResponse([]),
    );

    render(<DeadLetterPanel />);
    const row = (await screen.findByText('Magnesium Glycinate 400mg')).closest('li')!;
    fireEvent.click(within(row).getByRole('button', { name: 'Retry' }));

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith('/api/dead-letter', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ productId: 'prod-1', action: 'retry' }),
      }),
    );
  });

  it('posts a drop action for the pressed entry', async () => {
    const fetchMock = mockFetch(
      listResponse([entry()]),
      { ok: true, status: 200, json: async () => ({}) },
      listResponse([]),
    );

    render(<DeadLetterPanel />);
    const row = (await screen.findByText('Magnesium Glycinate 400mg')).closest('li')!;
    fireEvent.click(within(row).getByRole('button', { name: 'Drop' }));

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith('/api/dead-letter', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ productId: 'prod-1', action: 'drop' }),
      }),
    );
  });

  it('reloads the queue after an action so the panel reflects the mutation', async () => {
    mockFetch(
      listResponse([entry()]),
      { ok: true, status: 200, json: async () => ({}) },
      listResponse([]),
    );

    render(<DeadLetterPanel />);
    const row = (await screen.findByText('Magnesium Glycinate 400mg')).closest('li')!;
    fireEvent.click(within(row).getByRole('button', { name: 'Retry' }));

    expect(await screen.findByText(/dead-letter queue is empty/)).toBeDefined();
  });

  it('translates a not_found rejection into operator copy', async () => {
    mockFetch(
      listResponse([entry()]),
      { ok: false, status: 409, json: async () => ({ error: 'not_found' }) },
      listResponse([entry()]),
    );

    render(<DeadLetterPanel />);
    const row = (await screen.findByText('Magnesium Glycinate 400mg')).closest('li')!;
    fireEvent.click(within(row).getByRole('button', { name: 'Retry' }));

    expect((await screen.findByRole('alert')).textContent).toBe(
      'Product is no longer in the queue — refreshing…',
    );
  });

  it('translates a not_failed_status rejection into operator copy', async () => {
    mockFetch(
      listResponse([entry()]),
      { ok: false, status: 409, json: async () => ({ error: 'not_failed_status' }) },
      listResponse([entry()]),
    );

    render(<DeadLetterPanel />);
    const row = (await screen.findByText('Magnesium Glycinate 400mg')).closest('li')!;
    fireEvent.click(within(row).getByRole('button', { name: 'Drop' }));

    expect((await screen.findByRole('alert')).textContent).toBe(
      'Product is no longer in a failed state — refreshing…',
    );
  });

  it('falls back to the status code when the rejection carries no reason', async () => {
    mockFetch(
      listResponse([entry()]),
      { ok: false, status: 500, json: async () => ({}) },
      listResponse([entry()]),
    );

    render(<DeadLetterPanel />);
    const row = (await screen.findByText('Magnesium Glycinate 400mg')).closest('li')!;
    fireEvent.click(within(row).getByRole('button', { name: 'Retry' }));

    expect((await screen.findByRole('alert')).textContent).toBe('Action failed (500)');
  });

  it('reloads the queue even when the action was rejected', async () => {
    const fetchMock = mockFetch(
      listResponse([entry()]),
      { ok: false, status: 409, json: async () => ({ error: 'not_found' }) },
      listResponse([]),
    );

    render(<DeadLetterPanel />);
    const row = (await screen.findByText('Magnesium Glycinate 400mg')).closest('li')!;
    fireEvent.click(within(row).getByRole('button', { name: 'Retry' }));

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3));
  });

  it('leaves other entries pressable while one action is in flight', async () => {
    let releaseAction: (value: Partial<Response>) => void = () => {};
    const fetchMock = vi.fn();
    fetchMock.mockResolvedValueOnce(
      listResponse([entry(), entry({ productId: 'prod-2', name: 'Creatine' })]),
    );
    fetchMock.mockReturnValueOnce(
      new Promise<Partial<Response>>((resolve) => {
        releaseAction = resolve;
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    render(<DeadLetterPanel />);
    const first = (await screen.findByText('Magnesium Glycinate 400mg')).closest('li')!;
    fireEvent.click(within(first).getByRole('button', { name: 'Retry' }));

    const second = screen.getByText('Creatine').closest('li')!;
    await waitFor(() =>
      expect(
        within(second).getByRole('button', { name: 'Retry' }).hasAttribute('disabled'),
      ).toBe(false),
    );
    releaseAction({ ok: true, status: 200, json: async () => ({}) });
  });

  it('disables the pressed entry buttons while its action is in flight', async () => {
    let releaseAction: (value: Partial<Response>) => void = () => {};
    const fetchMock = vi.fn();
    fetchMock.mockResolvedValueOnce(listResponse([entry()]));
    fetchMock.mockReturnValueOnce(
      new Promise<Partial<Response>>((resolve) => {
        releaseAction = resolve;
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    render(<DeadLetterPanel />);
    const row = (await screen.findByText('Magnesium Glycinate 400mg')).closest('li')!;
    fireEvent.click(within(row).getByRole('button', { name: 'Retry' }));

    await waitFor(() =>
      expect(within(row).getByRole('button', { name: 'Drop' }).hasAttribute('disabled')).toBe(
        true,
      ),
    );
    releaseAction({ ok: true, status: 200, json: async () => ({}) });
  });

  it('survives a rejection body that is not valid JSON', async () => {
    mockFetch(
      listResponse([entry()]),
      {
        ok: false,
        status: 502,
        json: async () => {
          throw new SyntaxError('Unexpected token < in JSON');
        },
      },
      listResponse([entry()]),
    );

    render(<DeadLetterPanel />);
    const row = (await screen.findByText('Magnesium Glycinate 400mg')).closest('li')!;
    fireEvent.click(within(row).getByRole('button', { name: 'Retry' }));

    expect((await screen.findByRole('alert')).textContent).toBe('Action failed (502)');
  });
});
