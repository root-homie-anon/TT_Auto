import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Approval } from '../../shared/approval.js';
import type { AppConfig } from '../../shared/config.js';
import type { VideoQueueItem } from '../../shared/types.js';

const {
  mockReadApproval,
  mockArchiveApproval,
  mockLoadConfig,
  mockReadLastRun,
  mockReadPosted,
  mockReadVideoQueue,
  mockAppendError,
  mockMarkAsPosted,
} = vi.hoisted(() => ({
  mockReadApproval: vi.fn(),
  mockArchiveApproval: vi.fn(),
  mockLoadConfig: vi.fn(),
  mockReadLastRun: vi.fn(),
  mockReadPosted: vi.fn(),
  mockReadVideoQueue: vi.fn(),
  mockAppendError: vi.fn(),
  mockMarkAsPosted: vi.fn(),
}));

// Keep isExpired + schemas real; only the fs-touching reads/archives are mocked.
vi.mock('../../shared/approval.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../shared/approval.js')>();
  return { ...actual, readApproval: mockReadApproval, archiveApproval: mockArchiveApproval };
});

vi.mock('../../shared/config.js', () => ({
  loadConfig: mockLoadConfig,
  getProjectRoot: () => '/tmp/tt-auto-test',
}));

vi.mock('../../shared/state.js', () => ({
  readLastRun: mockReadLastRun,
  readPosted: mockReadPosted,
  readVideoQueue: mockReadVideoQueue,
  appendError: mockAppendError,
}));

vi.mock('../../content-manager/index.js', () => ({ markAsPosted: mockMarkAsPosted }));

import { postApprovedVideos, type PlatformPoster } from '../index.js';

const RUN_ID = 'run-1';
const NOW = new Date('2026-06-08T12:00:00.000Z');

function approval(overrides: Partial<Approval> = {}): Approval {
  return {
    runId: RUN_ID,
    approvedAt: new Date('2026-06-08T08:00:00.000Z').toISOString(),
    approvedVideos: [{ videoId: 'p1', productSlug: 'magnesium', title: 'Mag' }],
    expiresAt: new Date('2026-06-08T16:00:00.000Z').toISOString(),
    source: 'dashboard',
    ...overrides,
  };
}

function queueItem(productId: string): VideoQueueItem {
  return {
    productId,
    productName: `Product ${productId}`,
    videoPath: `/out/${productId}.mp4`,
    caption: 'cap',
    hashtags: ['#h'],
    productLink: 'https://shop/x',
    suggestedPostTime: NOW.toISOString(),
    status: 'post_ready',
    queuedAt: NOW.toISOString(),
  };
}

function okPoster(url = 'https://tiktok.com/v/1'): PlatformPoster {
  return { post: vi.fn().mockResolvedValue({ tiktokVideoUrl: url }) };
}

function run(poster: PlatformPoster) {
  return postApprovedVideos({ poster, now: NOW });
}

beforeEach(() => {
  vi.clearAllMocks();
  mockLoadConfig.mockReturnValue({ features: { autoPost: true } } as AppConfig);
  mockReadLastRun.mockReturnValue({ runId: RUN_ID, timestamp: NOW.toISOString() });
  mockReadPosted.mockReturnValue([]);
  mockReadVideoQueue.mockReturnValue([queueItem('p1')]);
});

describe('postApprovedVideos guards', () => {
  it('returns a zero-result with no error when no gate file exists', async () => {
    mockReadApproval.mockReturnValue(null);
    const poster = okPoster();
    const result = await run(poster);
    expect(result.postedCount).toBe(0);
    expect(poster.post).not.toHaveBeenCalled();
  });

  it('skips and leaves the file in place when autoPost is disabled', async () => {
    mockReadApproval.mockReturnValue(approval());
    mockLoadConfig.mockReturnValue({ features: { autoPost: false } } as AppConfig);
    const poster = okPoster();
    await run(poster);
    expect(poster.post).not.toHaveBeenCalled();
    expect(mockArchiveApproval).not.toHaveBeenCalled();
  });

  it('skips when the approval runId does not match the current run', async () => {
    mockReadApproval.mockReturnValue(approval({ runId: 'stale-run' }));
    const poster = okPoster();
    const result = await run(poster);
    expect(result.postedCount).toBe(0);
    expect(mockArchiveApproval).not.toHaveBeenCalled();
  });

  it('skips when there is no current run to match against', async () => {
    mockReadApproval.mockReturnValue(approval());
    mockReadLastRun.mockReturnValue(null);
    const poster = okPoster();
    await run(poster);
    expect(poster.post).not.toHaveBeenCalled();
  });

  it('archives to the expired bucket and posts nothing when past expiresAt', async () => {
    mockReadApproval.mockReturnValue(
      approval({ expiresAt: new Date('2026-06-08T11:00:00.000Z').toISOString() }),
    );
    const poster = okPoster();
    await run(poster);
    expect(poster.post).not.toHaveBeenCalled();
    expect(mockArchiveApproval).toHaveBeenCalledWith(expect.anything(), 'expired');
  });
});

describe('postApprovedVideos posting', () => {
  it('posts every approved video and archives on success', async () => {
    mockReadApproval.mockReturnValue(
      approval({
        approvedVideos: [
          { videoId: 'p1', productSlug: 'a', title: 'A' },
          { videoId: 'p2', productSlug: 'b', title: 'B' },
        ],
      }),
    );
    mockReadVideoQueue.mockReturnValue([queueItem('p1'), queueItem('p2')]);
    const poster = okPoster();
    const result = await run(poster);
    expect(result.postedCount).toBe(2);
    expect(mockArchiveApproval).toHaveBeenCalledWith(expect.anything(), 'success');
  });

  it('records the platform url against the productId in markAsPosted', async () => {
    mockReadApproval.mockReturnValue(approval());
    const poster = okPoster('https://tiktok.com/v/xyz');
    await run(poster);
    expect(mockMarkAsPosted).toHaveBeenCalledWith('p1', 'https://tiktok.com/v/xyz');
  });

  it('skips an already-posted video idempotently', async () => {
    mockReadApproval.mockReturnValue(approval());
    mockReadPosted.mockReturnValue([{ productId: 'p1' }]);
    const poster = okPoster();
    const result = await run(poster);
    expect(result.skippedCount).toBe(1);
    expect(poster.post).not.toHaveBeenCalled();
  });

  it('skips an approved video that is not in the current queue', async () => {
    mockReadApproval.mockReturnValue(approval());
    mockReadVideoQueue.mockReturnValue([]);
    const poster = okPoster();
    const result = await run(poster);
    expect(result.skippedCount).toBe(1);
    expect(poster.post).not.toHaveBeenCalled();
  });

  it('archives without posting when the approved list is empty', async () => {
    mockReadApproval.mockReturnValue(approval({ approvedVideos: [] }));
    const poster = okPoster();
    const result = await run(poster);
    expect(result.postedCount).toBe(0);
    expect(mockArchiveApproval).toHaveBeenCalledWith(expect.anything(), 'success');
  });

  it('records a failure and continues posting sibling videos', async () => {
    mockReadApproval.mockReturnValue(
      approval({
        approvedVideos: [
          { videoId: 'p1', productSlug: 'a', title: 'A' },
          { videoId: 'p2', productSlug: 'b', title: 'B' },
        ],
      }),
    );
    mockReadVideoQueue.mockReturnValue([queueItem('p1'), queueItem('p2')]);
    const poster: PlatformPoster = {
      post: vi
        .fn()
        .mockRejectedValueOnce(new Error('platform 503'))
        .mockResolvedValueOnce({ tiktokVideoUrl: 'https://tiktok.com/v/2' }),
    };
    const result = await run(poster);
    expect(result.postedCount).toBe(1);
    expect(result.failures).toHaveLength(1);
  });

  it('logs the poster failure to errors.json with the agent tag', async () => {
    mockReadApproval.mockReturnValue(approval());
    const poster: PlatformPoster = {
      post: vi.fn().mockRejectedValue(new Error('boom')),
    };
    await run(poster);
    expect(mockAppendError).toHaveBeenCalledWith(
      expect.objectContaining({ agent: 'poster', productId: 'p1' }),
    );
  });

  it('carries productSlug and error text on the failure record', async () => {
    mockReadApproval.mockReturnValue(approval());
    const poster: PlatformPoster = {
      post: vi.fn().mockRejectedValue(new Error('rate limited')),
    };
    const result = await run(poster);
    expect(result.failures[0]).toEqual({
      videoId: 'p1',
      productSlug: 'magnesium',
      error: 'rate limited',
    });
  });

  it('posts a duplicated videoId only once within a single approval', async () => {
    mockReadApproval.mockReturnValue(
      approval({
        approvedVideos: [
          { videoId: 'p1', productSlug: 'a', title: 'A' },
          { videoId: 'p1', productSlug: 'a', title: 'A' },
        ],
      }),
    );
    const poster = okPoster();
    const result = await run(poster);
    expect(result.postedCount).toBe(1);
    expect(result.skippedCount).toBe(1);
  });

  it('stamps processedAt from the injected clock', async () => {
    mockReadApproval.mockReturnValue(approval());
    const result = await run(okPoster());
    expect(result.processedAt).toBe(NOW.toISOString());
  });
});
