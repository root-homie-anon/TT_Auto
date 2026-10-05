import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PostedVideo, VideoQueueItem } from '../../shared/types.js';

/**
 * Tests for `getDailyBriefing` — the operator-facing summary printed at the end
 * of every `run-pipeline` run (`scripts/run-pipeline.ts:239`) and by the
 * `check-queue` status command (`scripts/check-queue.ts:97`).
 *
 * It had no coverage at all. Both script suites mock the whole content-manager
 * module, so the briefing read as tested at the call-site layer while the string
 * an operator actually reads was produced by nothing — which is how the
 * over-cap defect below survived.
 *
 * Mocked at the persistence boundary (`state.js` / `config.js`) like the sibling
 * content-manager suite; the briefing performs no fs writes of its own, so no
 * temp dir is needed.
 */

const NOW = new Date('2026-10-05T12:00:00.000Z');
const MAX_PER_WEEK = 5;

const { mockLoadConfig, mockReadVideoQueue, mockReadPosted } = vi.hoisted(() => ({
  mockLoadConfig: vi.fn(),
  mockReadVideoQueue: vi.fn(),
  mockReadPosted: vi.fn(),
}));

vi.mock('../../shared/config.js', () => ({
  getProjectRoot: () => '/tmp/tt-auto-daily-briefing-test',
  loadConfig: mockLoadConfig,
}));

vi.mock('../../shared/state.js', () => ({
  readVideoQueue: mockReadVideoQueue,
  writeVideoQueue: vi.fn(),
  readProductQueue: vi.fn(() => []),
  writeProductQueue: vi.fn(),
  readPosted: mockReadPosted,
  writePosted: vi.fn(),
}));

import { getDailyBriefing } from '../index.js';

function postedDaysAgo(days: number, id = `p${days}`): PostedVideo {
  const at = new Date(NOW);
  at.setDate(at.getDate() - days);
  return {
    productId: id,
    productName: `Product ${id}`,
    postedAt: at.toISOString(),
    tiktokVideoUrl: `https://tiktok.com/@h/${id}`,
    caption: 'caption',
    performance: {
      views: 0,
      likes: 0,
      comments: 0,
      shares: 0,
      clicks: 0,
      conversions: 0,
      commissionEarned: 0,
    },
  };
}

function queuedVideo(overrides: Partial<VideoQueueItem> = {}): VideoQueueItem {
  return {
    productId: 'q1',
    productName: 'Magnesium Glycinate Complex',
    videoPath: '/out/q1/video.mp4',
    caption: 'caption',
    hashtags: ['#health'],
    productLink: 'https://shop.tiktok.com/q1',
    suggestedPostTime: '2026-10-06T18:00:00.000Z',
    status: 'post_ready',
    queuedAt: '2026-10-05T09:00:00.000Z',
    ...overrides,
  };
}

/** The "Next slot frees" instant for a post, in the briefing's own format. */
function freesLabelFor(post: PostedVideo): string {
  const at = new Date(post.postedAt);
  at.setDate(at.getDate() + 7);
  return `Next slot frees: ${at.toLocaleString()}`;
}

function lineStartingWith(briefing: string, prefix: string): string | undefined {
  return briefing.split('\n').find((l) => l.startsWith(prefix));
}

describe('getDailyBriefing', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    mockLoadConfig.mockReturnValue({
      channel: { maxVideosPerWeek: MAX_PER_WEEK, pilotProgramActive: true },
      posting: { minHoursBetweenPosts: 4, optimalTimes: ['09:00', '18:00'] },
    });
    mockReadVideoQueue.mockReturnValue([]);
    mockReadPosted.mockReturnValue([]);
  });

  describe('the counts', () => {
    it('reports how many videos are waiting to post', () => {
      mockReadVideoQueue.mockReturnValue([queuedVideo({ productId: 'a' }), queuedVideo({ productId: 'b' })]);
      expect(lineStartingWith(getDailyBriefing(), 'Videos ready')).toBe('Videos ready to post: 2');
    });

    it('reports the trailing-week post count against the cap', () => {
      mockReadPosted.mockReturnValue([postedDaysAgo(1), postedDaysAgo(3)]);
      expect(lineStartingWith(getDailyBriefing(), 'Posted this week')).toBe('Posted this week: 2/5');
    });

    it('excludes a post that has rolled out of the trailing week', () => {
      mockReadPosted.mockReturnValue([postedDaysAgo(1), postedDaysAgo(30)]);
      expect(lineStartingWith(getDailyBriefing(), 'Posted this week')).toBe('Posted this week: 1/5');
    });

    it('reports the slots left under the cap', () => {
      mockReadPosted.mockReturnValue([postedDaysAgo(1), postedDaysAgo(2)]);
      expect(lineStartingWith(getDailyBriefing(), 'Remaining slots')).toBe('Remaining slots: 3');
    });

    it('reports no remaining slots at exactly the cap', () => {
      mockReadPosted.mockReturnValue([1, 2, 3, 4, 5].map((n) => postedDaysAgo(n)));
      expect(lineStartingWith(getDailyBriefing(), 'Remaining slots')).toBe('Remaining slots: 0');
    });

    /**
     * The cap is enforced when a video is packaged, not when it is posted, so
     * the trailing-week count can exceed it and the raw subtraction goes
     * negative. "Remaining slots: -1" is not a quantity an operator can act on;
     * the "Posted this week: 6/5" line above it already shows the overage.
     */
    it('reports zero rather than a negative slot count when over the cap', () => {
      mockReadPosted.mockReturnValue([1, 2, 3, 4, 5, 6].map((n) => postedDaysAgo(n)));
      const briefing = getDailyBriefing();
      expect(lineStartingWith(briefing, 'Posted this week')).toBe('Posted this week: 6/5');
      expect(lineStartingWith(briefing, 'Remaining slots')).toBe('Remaining slots: 0');
    });
  });

  describe('the next-up lines', () => {
    it('omits them when nothing is queued', () => {
      expect(getDailyBriefing()).not.toContain('Next up:');
    });

    it('names the head of the video queue', () => {
      mockReadVideoQueue.mockReturnValue([
        queuedVideo({ productId: 'head', productName: 'Head Product' }),
        queuedVideo({ productId: 'tail', productName: 'Tail Product' }),
      ]);
      const briefing = getDailyBriefing();
      expect(lineStartingWith(briefing, 'Next up:')).toBe('Next up: Head Product');
      expect(briefing).not.toContain('Tail Product');
    });

    it('truncates a long product name to 50 characters', () => {
      const long = 'A'.repeat(80);
      mockReadVideoQueue.mockReturnValue([queuedVideo({ productName: long })]);
      expect(lineStartingWith(getDailyBriefing(), 'Next up:')).toBe(`Next up: ${'A'.repeat(50)}`);
    });

    it('shows the queued suggested post time for the head item', () => {
      const suggested = '2026-10-06T18:00:00.000Z';
      mockReadVideoQueue.mockReturnValue([queuedVideo({ suggestedPostTime: suggested })]);
      expect(lineStartingWith(getDailyBriefing(), 'Suggested time:')).toBe(
        `Suggested time: ${new Date(suggested).toLocaleString()}`,
      );
    });
  });

  describe('the next-slot-frees line', () => {
    it('is omitted while slots remain', () => {
      mockReadPosted.mockReturnValue([postedDaysAgo(1)]);
      expect(getDailyBriefing()).not.toContain('Next slot frees');
    });

    it('names the oldest post rolling off when exactly at the cap', () => {
      const oldest = postedDaysAgo(6, 'oldest');
      mockReadPosted.mockReturnValue([
        oldest,
        postedDaysAgo(5),
        postedDaysAgo(4),
        postedDaysAgo(3),
        postedDaysAgo(1),
      ]);
      expect(lineStartingWith(getDailyBriefing(), 'Next slot frees')).toBe(freesLabelFor(oldest));
    });

    /**
     * The defect this suite was written for. Over the cap, the oldest post
     * rolling off leaves the count still at the cap, so no slot opens then —
     * the briefing was sending the operator to run the pipeline a day early,
     * where `buildPostingPackage` would refuse every product with only a
     * "Weekly posting limit reached" log line to show for it.
     */
    it('does not name the oldest post when the count is over the cap', () => {
      const oldest = postedDaysAgo(6, 'oldest');
      const secondOldest = postedDaysAgo(5, 'second');
      mockReadPosted.mockReturnValue([
        oldest,
        secondOldest,
        postedDaysAgo(4),
        postedDaysAgo(3),
        postedDaysAgo(2),
        postedDaysAgo(1),
      ]);
      const line = lineStartingWith(getDailyBriefing(), 'Next slot frees');
      expect(line).not.toBe(freesLabelFor(oldest));
      expect(line).toBe(freesLabelFor(secondOldest));
    });

    it('waits for every surplus post to roll off when two over the cap', () => {
      const thirdOldest = postedDaysAgo(4, 'third');
      mockReadPosted.mockReturnValue([
        postedDaysAgo(6, 'oldest'),
        postedDaysAgo(5, 'second'),
        thirdOldest,
        postedDaysAgo(3),
        postedDaysAgo(2),
        postedDaysAgo(1),
        postedDaysAgo(0.5, 'newest'),
      ]);
      expect(lineStartingWith(getDailyBriefing(), 'Next slot frees')).toBe(freesLabelFor(thirdOldest));
    });

    it('is omitted when the cap is zero and nothing has been posted', () => {
      mockLoadConfig.mockReturnValue({
        channel: { maxVideosPerWeek: 0, pilotProgramActive: true },
        posting: { minHoursBetweenPosts: 4, optimalTimes: ['09:00'] },
      });
      mockReadPosted.mockReturnValue([]);
      const briefing = getDailyBriefing();
      expect(lineStartingWith(briefing, 'Remaining slots')).toBe('Remaining slots: 0');
      expect(briefing).not.toContain('Next slot frees');
    });
  });

  it('opens with the briefing header', () => {
    expect(getDailyBriefing().split('\n')[0]).toBe('--- Daily Briefing ---');
  });
});
