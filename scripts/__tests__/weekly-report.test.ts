import { describe, it, expect, vi, beforeEach } from 'vitest';

// ---------------------------------------------------------------------------
// The first test file for `scripts/weekly-report.ts` — ten lines, and the
// smallest of the ten operator entry points, but not a read.
//
// `analyzePerformance()` is the ONLY writer of `analyst-signals.json`, which
// `researcher/scorer.ts` reads to apply the commission floor, the avoid-category
// cap and the +10 boost, and which `scriptwriter/prompt-builder.ts` reads for
// `winningHookPatterns`. So `npm run weekly-report` silently changes what the
// next pipeline run queues and what it writes scripts about. Importing this
// module used to perform that write, which is why it had no test.
//
// Two properties are worth pinning and neither is visible from reading the
// file's name: that it writes at all, and the ORDER — the report describes the
// state *before* the analysis that overwrites it, so swapping the two lines
// would make the report describe its own output.
// ---------------------------------------------------------------------------

const { mockGetWeeklyReport, mockAnalyzePerformance } = vi.hoisted(() => ({
  mockGetWeeklyReport: vi.fn(),
  mockAnalyzePerformance: vi.fn(),
}));

vi.mock('../../src/analyst/index.js', () => ({
  getWeeklyReport: mockGetWeeklyReport,
  analyzePerformance: mockAnalyzePerformance,
}));

import { main } from '../weekly-report.js';

let logSpy: ReturnType<typeof vi.spyOn>;
const order: string[] = [];

beforeEach(() => {
  vi.clearAllMocks();
  order.length = 0;
  logSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined);
  mockGetWeeklyReport.mockImplementation(() => {
    order.push('report');
    return 'WEEKLY REPORT BODY';
  });
  mockAnalyzePerformance.mockImplementation(() => {
    order.push('analyze');
  });
});

describe('weekly-report main', () => {
  it('prints the report body', () => {
    main();
    expect(logSpy.mock.calls.map((c: unknown[]) => String(c[0])).join('\n')).toContain(
      'WEEKLY REPORT BODY',
    );
  });

  it('runs the analysis that rewrites analyst-signals.json', () => {
    main();
    expect(mockAnalyzePerformance).toHaveBeenCalledTimes(1);
  });

  // The report must be read BEFORE the analysis replaces the signals it
  // describes. Swapping the two statements leaves both assertions above green.
  it('reads the report before running the analysis that overwrites it', () => {
    main();
    expect(order).toEqual(['report', 'analyze']);
  });
});
