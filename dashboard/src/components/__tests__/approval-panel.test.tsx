/**
 * @vitest-environment jsdom
 *
 * The approval panel is the dashboard half of the auto-post gate (D2c). Its
 * pure decisions live in `lib/approval-view.ts` and its persistence in
 * `lib/approval.ts`, both covered — what has never been exercised is the panel
 * that turns a checkbox selection into an `{action: 'approve', videoIds}` POST,
 * and the two banners that tell an operator their approval will never fire.
 */

import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Approval, ApprovalState, VideoQueueItem } from '@/lib/approval';
import { ApprovalPanel } from '@/components/approval-panel';

const RUN_ID = 'run-2026-09-02';

function video(overrides: Partial<VideoQueueItem> = {}): VideoQueueItem {
  return {
    productId: 'prod-1',
    productName: 'Magnesium Glycinate 400mg',
    videoPath: 'output/2026-09-02/prod-1-final.mp4',
    caption: 'Sleep better tonight',
    hashtags: ['#magnesium'],
    productLink: 'https://shop.example/prod-1',
    suggestedPostTime: '2026-09-02T18:00:00.000Z',
    status: 'post_ready',
    queuedAt: '2026-09-02T09:00:00.000Z',
    ...overrides,
  };
}

function approval(overrides: Partial<Approval> = {}): Approval {
  return {
    runId: RUN_ID,
    approvedAt: '2026-09-02T09:00:00.000Z',
    approvedVideos: [{ videoId: 'prod-1', productSlug: 'magnesium', title: 'Magnesium' }],
    expiresAt: '2099-01-01T00:00:00.000Z',
    source: 'dashboard',
    ...overrides,
  };
}

function state(overrides: Partial<ApprovalState> = {}): ApprovalState {
  return { runId: RUN_ID, postReady: [], approval: null, ...overrides };
}

function stateResponse(value: ApprovalState): Partial<Response> {
  return { ok: true, status: 200, json: async () => value };
}

function mockFetch(...responses: Array<Partial<Response>>) {
  const fetchMock = vi.fn();
  for (const res of responses) fetchMock.mockResolvedValueOnce(res);
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

/** The panel POSTs, then immediately re-GETs; both actions need two responses. */
function okThen(next: ApprovalState): Array<Partial<Response>> {
  return [{ ok: true, status: 200, json: async () => ({}) }, stateResponse(next)];
}

beforeEach(() => {
  vi.unstubAllGlobals();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('ApprovalPanel', () => {
  it('shows a loading message before the approval state arrives', () => {
    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(() => {})));

    render(<ApprovalPanel />);

    expect(screen.getByText('Loading approval state…')).toBeDefined();
  });

  it('requests the approval state uncached so a cancelled gate is not served stale', async () => {
    const fetchMock = mockFetch(stateResponse(state()));

    render(<ApprovalPanel />);

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith('/api/approval', { cache: 'no-store' }),
    );
  });

  it('explains that nothing can be approved before a run exists', async () => {
    mockFetch(stateResponse(state({ runId: null })));

    render(<ApprovalPanel />);

    expect(
      await screen.findByText(
        'No pipeline run recorded — run the pipeline to surface videos for approval.',
      ),
    ).toBeDefined();
  });

  it('chips a run-less gate as No run', async () => {
    mockFetch(stateResponse(state({ runId: null })));

    render(<ApprovalPanel />);

    expect((await screen.findByRole('status')).textContent).toBe('No run');
  });

  it('chips a run with no pending approval as Idle', async () => {
    mockFetch(stateResponse(state({ postReady: [video()] })));

    render(<ApprovalPanel />);

    expect((await screen.findByRole('status')).textContent).toBe('Idle');
  });

  it('chips an in-window approval for the current run as Armed', async () => {
    mockFetch(stateResponse(state({ approval: { approval: approval(), expired: false } })));

    render(<ApprovalPanel />);

    expect((await screen.findByRole('status')).textContent).toBe('Armed');
  });

  it('warns that a lapsed approval will be ignored by the poster', async () => {
    mockFetch(stateResponse(state({ approval: { approval: approval(), expired: true } })));

    render(<ApprovalPanel />);

    expect((await screen.findByRole('alert')).textContent).toBe(
      'This approval has lapsed its 8-hour window — the poster will ignore it. Cancel it and re-approve before the next run.',
    );
  });

  it('warns that an approval from an earlier run will never fire', async () => {
    mockFetch(
      stateResponse(
        state({
          approval: { approval: approval({ runId: 'run-yesterday' }), expired: false },
        }),
      ),
    );

    render(<ApprovalPanel />);

    expect((await screen.findByRole('alert')).textContent).toBe(
      'This approval is for an earlier pipeline run and will not fire. Cancel it and approve against the current run.',
    );
  });

  it('leaves a healthy armed approval unwarned', async () => {
    mockFetch(stateResponse(state({ approval: { approval: approval(), expired: false } })));

    render(<ApprovalPanel />);

    await screen.findByRole('status');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('reports how many videos a pending approval covers', async () => {
    mockFetch(stateResponse(state({ approval: { approval: approval(), expired: false } })));

    render(<ApprovalPanel />);

    expect(await screen.findByText('1 video approved')).toBeDefined();
  });

  it('pluralizes the pending-approval count', async () => {
    mockFetch(
      stateResponse(
        state({
          approval: {
            approval: approval({
              approvedVideos: [
                { videoId: 'prod-1', productSlug: 'magnesium', title: 'Magnesium' },
                { videoId: 'prod-2', productSlug: 'creatine', title: 'Creatine' },
              ],
            }),
            expired: false,
          },
        }),
      ),
    );

    render(<ApprovalPanel />);

    expect(await screen.findByText('2 videos approved')).toBeDefined();
  });

  it('explains the empty post-ready queue rather than showing a bare section', async () => {
    mockFetch(stateResponse(state()));

    render(<ApprovalPanel />);

    expect(
      await screen.findByText(
        'No videos are post-ready — approvals open after a run packages output.',
      ),
    ).toBeDefined();
  });

  it('lists every post-ready video as a selectable candidate', async () => {
    mockFetch(
      stateResponse(
        state({
          postReady: [video(), video({ productId: 'prod-2', productName: 'Creatine' })],
        }),
      ),
    );

    render(<ApprovalPanel />);

    expect((await screen.findAllByRole('checkbox')).length).toBe(2);
  });

  it('disables approval until at least one candidate is selected', async () => {
    mockFetch(stateResponse(state({ postReady: [video()] })));

    render(<ApprovalPanel />);

    expect(
      (await screen.findByRole('button', { name: /Approve/ })).hasAttribute('disabled'),
    ).toBe(true);
  });

  it('counts the selection in the approve button label', async () => {
    mockFetch(stateResponse(state({ postReady: [video()] })));

    render(<ApprovalPanel />);
    fireEvent.click(await screen.findByRole('checkbox'));

    expect(screen.getByRole('button', { name: 'Approve 1 selected' })).toBeDefined();
  });

  it('deselects a candidate that is clicked twice', async () => {
    mockFetch(stateResponse(state({ postReady: [video()] })));

    render(<ApprovalPanel />);
    const box = await screen.findByRole('checkbox');
    fireEvent.click(box);
    fireEvent.click(box);

    expect(screen.getByRole('button', { name: 'Approve 0 selected' })).toBeDefined();
  });

  it('posts only the selected video ids', async () => {
    const fetchMock = mockFetch(
      stateResponse(
        state({
          postReady: [video(), video({ productId: 'prod-2', productName: 'Creatine' })],
        }),
      ),
      ...okThen(state()),
    );

    render(<ApprovalPanel />);
    const row = (await screen.findByText('Creatine')).closest('li')!;
    fireEvent.click(within(row).getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: 'Approve 1 selected' }));

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith('/api/approval', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'approve', videoIds: ['prod-2'] }),
      }),
    );
  });

  it('posts a cancel action for a pending approval', async () => {
    const fetchMock = mockFetch(
      stateResponse(state({ approval: { approval: approval(), expired: false } })),
      ...okThen(state()),
    );

    render(<ApprovalPanel />);
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel approval' }));

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith('/api/approval', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'cancel' }),
      }),
    );
  });

  it('reloads the state after an approval so the new gate is reflected', async () => {
    mockFetch(
      stateResponse(state({ postReady: [video()] })),
      ...okThen(state({ approval: { approval: approval(), expired: false } })),
    );

    render(<ApprovalPanel />);
    fireEvent.click(await screen.findByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: 'Approve 1 selected' }));

    expect(await screen.findByText('1 video approved')).toBeDefined();
  });

  it('clears the selection once an approval succeeds', async () => {
    mockFetch(
      stateResponse(state({ postReady: [video()] })),
      ...okThen(state({ postReady: [video()] })),
    );

    render(<ApprovalPanel />);
    fireEvent.click(await screen.findByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: 'Approve 1 selected' }));

    expect(await screen.findByRole('button', { name: 'Approve 0 selected' })).toBeDefined();
  });

  it('drops a selection whose video left the post-ready queue on reload', async () => {
    mockFetch(
      stateResponse(
        state({
          postReady: [video(), video({ productId: 'prod-2', productName: 'Creatine' })],
        }),
      ),
      { ok: false, status: 409, json: async () => ({ error: 'unknown_ids' }) },
      stateResponse(state({ postReady: [video()] })),
    );

    render(<ApprovalPanel />);
    const row = (await screen.findByText('Creatine')).closest('li')!;
    fireEvent.click(within(row).getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: 'Approve 1 selected' }));

    expect(await screen.findByRole('button', { name: 'Approve 0 selected' })).toBeDefined();
  });

  it('translates a no_run rejection into operator copy', async () => {
    mockFetch(
      stateResponse(state({ postReady: [video()] })),
      { ok: false, status: 409, json: async () => ({ error: 'no_run' }) },
      stateResponse(state({ postReady: [video()] })),
    );

    render(<ApprovalPanel />);
    fireEvent.click(await screen.findByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: 'Approve 1 selected' }));

    expect((await screen.findByRole('alert')).textContent).toBe(
      'No pipeline run is recorded yet — run the pipeline first.',
    );
  });

  it('translates an unknown_ids rejection into operator copy', async () => {
    mockFetch(
      stateResponse(state({ postReady: [video()] })),
      { ok: false, status: 409, json: async () => ({ error: 'unknown_ids' }) },
      stateResponse(state({ postReady: [video()] })),
    );

    render(<ApprovalPanel />);
    fireEvent.click(await screen.findByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: 'Approve 1 selected' }));

    expect((await screen.findByRole('alert')).textContent).toBe(
      'Some selected videos are no longer in the queue. Refreshing…',
    );
  });

  it('falls back to the status code when the rejection carries no reason', async () => {
    mockFetch(
      stateResponse(state({ postReady: [video()] })),
      { ok: false, status: 500, json: async () => ({}) },
      stateResponse(state({ postReady: [video()] })),
    );

    render(<ApprovalPanel />);
    fireEvent.click(await screen.findByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: 'Approve 1 selected' }));

    expect((await screen.findByRole('alert')).textContent).toBe('Request failed (500)');
  });

  it('reloads the state even when the action was rejected', async () => {
    const fetchMock = mockFetch(
      stateResponse(state({ postReady: [video()] })),
      { ok: false, status: 500, json: async () => ({}) },
      stateResponse(state({ postReady: [video()] })),
    );

    render(<ApprovalPanel />);
    fireEvent.click(await screen.findByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: 'Approve 1 selected' }));

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3));
  });

  it('reports a failed load instead of showing an empty gate', async () => {
    mockFetch({ ok: false, status: 503, json: async () => ({}) });

    render(<ApprovalPanel />);

    expect((await screen.findByRole('alert')).textContent).toBe(
      'Failed to load approval state (503)',
    );
  });

  it('re-requests the state when the load-failure retry button is pressed', async () => {
    mockFetch(
      { ok: false, status: 500, json: async () => ({}) },
      stateResponse(state({ postReady: [video()] })),
    );

    render(<ApprovalPanel />);
    fireEvent.click(await screen.findByRole('button', { name: 'Retry' }));

    expect(await screen.findByText('Magnesium Glycinate 400mg')).toBeDefined();
  });

  it('states that approvals stay inert until the autoPost flag is enabled', async () => {
    mockFetch(stateResponse(state()));

    render(<ApprovalPanel />);

    expect(await screen.findByText(/Approvals stay inert until/)).toBeDefined();
  });
});
