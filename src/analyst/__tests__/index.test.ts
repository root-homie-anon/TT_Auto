import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { PostedVideo, VideoPerformance } from '../../shared/types.js';

// ---------------------------------------------------------------------------
// Boundary mocks — config and state persistence only. The pure collaborators
// (calculateMetrics / inferCategory / classifyCategoriesByEngagement) stay REAL,
// so the shell is exercised against genuine scoring rather than a stubbed answer.
// ---------------------------------------------------------------------------

const {
  mockLoadConfig,
  mockReadPosted,
  mockWritePosted,
  mockReadResearchLog,
  mockWriteAnalystSignals,
} = vi.hoisted(() => ({
  mockLoadConfig: vi.fn(),
  mockReadPosted: vi.fn(),
  mockWritePosted: vi.fn(),
  mockReadResearchLog: vi.fn(),
  mockWriteAnalystSignals: vi.fn(),
}));

vi.mock('../../shared/config.js', () => ({
  loadConfig: mockLoadConfig,
}));

vi.mock('../../shared/state.js', () => ({
  readPosted: mockReadPosted,
  writePosted: mockWritePosted,
  readResearchLog: mockReadResearchLog,
  writeAnalystSignals: mockWriteAnalystSignals,
}));

const { updatePerformance, analyzePerformance, generateSignals, getWeeklyReport } =
  await import('../index.js');

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

function performance(overrides: Partial<VideoPerformance> = {}): VideoPerformance {
  return {
    views: 0,
    likes: 0,
    comments: 0,
    shares: 0,
    clicks: 0,
    conversions: 0,
    commissionEarned: 0,
    ...overrides,
  } as VideoPerformance;
}

function postedVideo(overrides: Partial<PostedVideo> = {}): PostedVideo {
  return {
    productId: 'p-1',
    productName: 'Ashwagandha Gummies',
    postedAt: '2026-08-28T12:00:00.000Z',
    performance: performance(),
    ...overrides,
  } as PostedVideo;
}

/** Engagement rate rises with likes, so these three rank deterministically. */
function ranked(): PostedVideo[] {
  return [
    postedVideo({
      productId: 'mid',
      productName: 'Magnesium Glycinate',
      performance: performance({ views: 1000, likes: 50, commissionEarned: 10 }),
    }),
    postedVideo({
      productId: 'best',
      productName: 'Creatine Monohydrate Powder',
      performance: performance({ views: 1000, likes: 300, commissionEarned: 40 }),
    }),
    postedVideo({
      productId: 'worst',
      productName: 'Collagen Peptides',
      performance: performance({ views: 1000, likes: 5, commissionEarned: 1 }),
    }),
  ];
}

let logs: string[] = [];
let errors: string[] = [];

beforeEach(() => {
  vi.clearAllMocks();
  logs = [];
  errors = [];
  vi.spyOn(console, 'log').mockImplementation((...a) => void logs.push(a.join(' ')));
  vi.spyOn(console, 'error').mockImplementation((...a) => void errors.push(a.join(' ')));
});

afterEach(() => {
  vi.restoreAllMocks();
});

const output = () => logs.join('\n');

// ---------------------------------------------------------------------------
// updatePerformance
// ---------------------------------------------------------------------------

describe('updatePerformance', () => {
  it('merges the patch into the matching post', () => {
    const posted = [postedVideo({ productId: 'p-1' })];
    mockReadPosted.mockReturnValue(posted);

    updatePerformance('p-1', { views: 500 });

    expect(mockWritePosted.mock.calls[0]![0]![0]!.performance.views).toBe(500);
  });

  it('leaves fields the patch omits untouched', () => {
    mockReadPosted.mockReturnValue([
      postedVideo({ performance: performance({ views: 10, likes: 7 }) }),
    ]);

    updatePerformance('p-1', { views: 500 });

    expect(mockWritePosted.mock.calls[0]![0]![0]!.performance.likes).toBe(7);
  });

  it('writes nothing when the product is not in the posted log', () => {
    mockReadPosted.mockReturnValue([postedVideo({ productId: 'p-1' })]);

    updatePerformance('nope', { views: 500 });

    expect(mockWritePosted).not.toHaveBeenCalled();
  });

  it('reports an unknown product on stderr', () => {
    mockReadPosted.mockReturnValue([]);

    updatePerformance('ghost', { views: 1 });

    expect(errors.join('\n')).toContain('ghost');
  });

  it('reports success to the caller when the record was written', () => {
    mockReadPosted.mockReturnValue([postedVideo({ productId: 'p-1' })]);

    expect(updatePerformance('p-1', { views: 500 })).toBe(true);
  });

  it('reports failure to the caller when the product is unknown', () => {
    // `update-performance.ts --file` counts its successes from this return
    // value. While it was `void`, a bulk import whose ids all missed printed the
    // same "Updated N videos" line as one that landed.
    mockReadPosted.mockReturnValue([postedVideo({ productId: 'p-1' })]);

    expect(updatePerformance('nope', { views: 500 })).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// analyzePerformance
// ---------------------------------------------------------------------------

describe('analyzePerformance', () => {
  it('says so when no post has views yet', () => {
    mockReadPosted.mockReturnValue([postedVideo()]);

    analyzePerformance();

    expect(output()).toContain('No performance data available yet');
  });

  it('names the highest-engagement video as best', () => {
    mockReadPosted.mockReturnValue(ranked());

    analyzePerformance();

    expect(output()).toContain('Best performer: Creatine Monohydrate Powder');
  });

  it('names the lowest-engagement video as worst', () => {
    mockReadPosted.mockReturnValue(ranked());

    analyzePerformance();

    expect(output()).toContain('Worst performer: Collagen Peptides');
  });

  it('omits the worst line when only one video has data', () => {
    mockReadPosted.mockReturnValue([
      postedVideo({ performance: performance({ views: 100, likes: 10 }) }),
    ]);

    analyzePerformance();

    expect(output()).not.toContain('Worst performer');
  });

  it('totals revenue across every video with data', () => {
    mockReadPosted.mockReturnValue(ranked());

    analyzePerformance();

    expect(output()).toContain('Total revenue: $51.00');
  });

  // Videos with zero views are excluded before the division, which is what keeps
  // avg revenue/view from being NaN on a run where nothing has landed yet.
  it('excludes zero-view videos from the totals', () => {
    mockReadPosted.mockReturnValue([
      postedVideo({ performance: performance({ views: 1000, commissionEarned: 10 }) }),
      postedVideo({ productId: 'p-2', performance: performance({ commissionEarned: 999 }) }),
    ]);

    analyzePerformance();

    expect(output()).toContain('Total revenue: $10.00');
  });
});

// ---------------------------------------------------------------------------
// generateSignals
// ---------------------------------------------------------------------------

describe('generateSignals', () => {
  it('refuses to draw conclusions from fewer than three videos', () => {
    mockReadPosted.mockReturnValue([
      postedVideo({ performance: performance({ views: 100, likes: 50 }) }),
      postedVideo({ productId: 'p-2', performance: performance({ views: 100, likes: 1 }) }),
    ]);

    const signals = generateSignals();

    expect(signals.notes).toContain('Insufficient data');
  });

  it('names no categories when the data is insufficient', () => {
    mockReadPosted.mockReturnValue([
      postedVideo({ performance: performance({ views: 100, likes: 50 }) }),
    ]);

    const signals = generateSignals();

    expect(signals.highPerformingCategories).toEqual([]);
  });

  it('still writes the signals file when the data is insufficient', () => {
    mockReadPosted.mockReturnValue([]);

    generateSignals();

    expect(mockWriteAnalystSignals).toHaveBeenCalledTimes(1);
  });

  it('counts only videos with views as contributing', () => {
    mockReadPosted.mockReturnValue([...ranked(), postedVideo({ productId: 'silent' })]);

    const signals = generateSignals();

    expect(signals.contributingVideoCount).toBe(3);
  });

  it('persists exactly what it returns', () => {
    mockReadPosted.mockReturnValue(ranked());

    const signals = generateSignals();

    expect(mockWriteAnalystSignals).toHaveBeenCalledWith(signals);
  });

  it('stamps the signals with a generation time', () => {
    mockReadPosted.mockReturnValue(ranked());

    const signals = generateSignals();

    expect(Date.parse(signals.updatedAt)).not.toBeNaN();
  });

  it('reports the bottom-quartile revenue in its notes', () => {
    mockReadPosted.mockReturnValue(ranked());

    const signals = generateSignals();

    expect(signals.notes).toContain('Bottom quartile revenue:');
  });

  // --- The three fields the analyst never populates -------------------------
  //
  // These pin a real gap rather than endorse it (see the backlog note filed with
  // this suite). `generateSignals` is the ONLY writer of analyst-signals.json, so
  // whatever it leaves at its initial value is permanently that value in
  // production — and three consumers are reading these:
  //
  //   - researcher/scorer.ts:198 gates rule §4.1 on minCommissionRateThreshold > 0
  //   - scriptwriter/prompt-builder.ts:41 reads winningHookPatterns
  //   - dashboard/src/lib/signals.ts documents §4.1 as "active when ... > 0"
  //
  // Each is therefore dead code today. If a future change starts populating any
  // of them, these three tests fail and force the author to confirm it is meant.

  it('never populates minCommissionRateThreshold, so the scorer commission floor stays off', () => {
    mockReadPosted.mockReturnValue(ranked());

    const signals = generateSignals();

    expect(signals.minCommissionRateThreshold).toBe(0);
  });

  it('never populates winningHookPatterns, so the scriptwriter feedback loop stays off', () => {
    mockReadPosted.mockReturnValue(ranked());

    const signals = generateSignals();

    expect(signals.winningHookPatterns).toEqual([]);
  });

  it('never populates winningFormats', () => {
    mockReadPosted.mockReturnValue(ranked());

    const signals = generateSignals();

    expect(signals.winningFormats).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// getWeeklyReport
// ---------------------------------------------------------------------------

describe('getWeeklyReport', () => {
  const config = {
    channel: { maxVideosPerWeek: 5, pilotProgramActive: false },
  };

  beforeEach(() => {
    mockLoadConfig.mockReturnValue(config);
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-09-01T12:00:00.000Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('counts posts from the trailing week against the weekly cap', () => {
    mockReadPosted.mockReturnValue([
      postedVideo({ postedAt: '2026-08-30T12:00:00.000Z' }),
      postedVideo({ productId: 'p-2', postedAt: '2026-08-29T12:00:00.000Z' }),
    ]);

    expect(getWeeklyReport()).toContain('Videos posted: 2/5');
  });

  it('excludes a post older than the trailing week', () => {
    mockReadPosted.mockReturnValue([
      postedVideo({ postedAt: '2026-08-30T12:00:00.000Z' }),
      postedVideo({ productId: 'old', postedAt: '2026-08-01T12:00:00.000Z' }),
    ]);

    expect(getWeeklyReport()).toContain('Videos posted: 1/5');
  });

  it('names the most-viewed video of the week', () => {
    mockReadPosted.mockReturnValue([
      postedVideo({
        productName: 'Magnesium Glycinate',
        postedAt: '2026-08-30T12:00:00.000Z',
        performance: performance({ views: 100 }),
      }),
      postedVideo({
        productId: 'p-2',
        productName: 'Creatine Monohydrate Powder',
        postedAt: '2026-08-29T12:00:00.000Z',
        performance: performance({ views: 9000 }),
      }),
    ]);

    expect(getWeeklyReport()).toContain('Best video: Creatine Monohydrate Powder');
  });

  it('omits the best-video block when nothing has views', () => {
    mockReadPosted.mockReturnValue([postedVideo({ postedAt: '2026-08-30T12:00:00.000Z' })]);

    expect(getWeeklyReport()).not.toContain('Best video:');
  });

  it('sums commission across the week', () => {
    mockReadPosted.mockReturnValue([
      postedVideo({
        postedAt: '2026-08-30T12:00:00.000Z',
        performance: performance({ views: 10, commissionEarned: 12.5 }),
      }),
      postedVideo({
        productId: 'p-2',
        postedAt: '2026-08-29T12:00:00.000Z',
        performance: performance({ views: 10, commissionEarned: 2.25 }),
      }),
    ]);

    expect(getWeeklyReport()).toContain('Total commission: $14.75');
  });

  it('omits the pilot block when the pilot is inactive', () => {
    mockReadPosted.mockReturnValue([]);

    expect(getWeeklyReport()).not.toContain('Pilot program');
  });

  // The pilot line counts ALL posts ever, not the week's — it is a programme
  // total sitting inside a weekly report, which is deliberate but easy to misread.
  it('reports the all-time post count in the pilot block, not the weekly one', () => {
    mockLoadConfig.mockReturnValue({
      channel: { maxVideosPerWeek: 5, pilotProgramActive: true },
    });
    mockReadPosted.mockReturnValue([
      postedVideo({ postedAt: '2026-08-30T12:00:00.000Z' }),
      postedVideo({ productId: 'old-1', postedAt: '2026-01-01T12:00:00.000Z' }),
      postedVideo({ productId: 'old-2', postedAt: '2026-02-01T12:00:00.000Z' }),
    ]);

    const report = getWeeklyReport();

    expect(report).toContain('Videos posted: 1/5');
    expect(report).toContain('Total videos posted (all time): 3');
  });
});
