import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { VideoQueueItem } from '../../src/shared/types.js';

// ---------------------------------------------------------------------------
// The first test file for `scripts/approve.ts` — the sixth of the ten operator
// entry points to be made importable.
//
// It was untestable rather than untested, and it is the highest-stakes of the
// set: this shell writes `state/approval.json`, the gate file the poster (D2b)
// reads to decide which videos get posted to a live TikTok account. The module
// called `main()` at import time, so importing it to reach that write would
// perform it — against whatever the real `state/` happened to hold — and the
// `process.exit(1)` refusal paths would have killed the runner on the way.
//
// The *selection* is already covered: `src/poster/approve-cli.ts` is pure and
// has its own suite. What nothing could reach is the half that decides whether
// a gate is WRITTEN AT ALL — the three refusals (no run, unknown ids, and the
// partial-selection case where some ids resolve and some do not) and the
// `source: 'cli'` provenance the audit trail depends on. A refusal that writes
// anyway is the one failure here that cannot be undone by a later run: the
// poster would post it.
//
// Boundary mocks only: state and the approval writer. `approve-cli.ts` stays
// REAL, so the selection runs through the genuine dedup/unknown-id logic rather
// than a restatement of it — a mocked `resolveApprovalSelection` would let this
// file agree with itself about which ids are valid.
// ---------------------------------------------------------------------------

const { mockReadLastRun, mockReadVideoQueue, mockCancelApproval, mockWriteApproval } = vi.hoisted(
  () => ({
    mockReadLastRun: vi.fn(),
    mockReadVideoQueue: vi.fn(),
    mockCancelApproval: vi.fn(),
    mockWriteApproval: vi.fn(),
  }),
);

vi.mock('../../src/shared/state.js', () => ({
  readLastRun: mockReadLastRun,
  readVideoQueue: mockReadVideoQueue,
}));

vi.mock('../../src/shared/approval.js', () => ({
  APPROVAL_WINDOW_HOURS: 12,
  cancelApproval: mockCancelApproval,
  writeApproval: mockWriteApproval,
}));

import { listQueue, main, printUsage } from '../approve.js';

/**
 * The two refusal paths call `process.exit(1)`, which does not return — so a
 * mock that merely records the call lets execution continue into the
 * `writeApproval` the real process would never reach. Throwing is what makes
 * the mock behave like the `never` the signature promises, and it is what keeps
 * the "no gate was written" assertions honest. Mirrors update-commission.test.ts.
 */
class Exited extends Error {
  constructor(readonly code: number | undefined) {
    super(`process.exit(${code})`);
  }
}

function queueItem(productId: string, productName = `Product ${productId}`): VideoQueueItem {
  return {
    productId,
    productName,
    videoPath: `output/2026-10-01/${productId}-final.mp4`,
    caption: 'caption',
    hashtags: ['#health'],
    productLink: `https://shop.example.com/${productId}`,
    suggestedPostTime: '2026-10-01T18:00:00.000Z',
    status: 'post_ready',
    queuedAt: '2026-10-01T09:00:00.000Z',
  };
}

let logSpy: ReturnType<typeof vi.spyOn>;
let errorSpy: ReturnType<typeof vi.spyOn>;
let warnSpy: ReturnType<typeof vi.spyOn>;
let argv: string[];

beforeEach(() => {
  vi.clearAllMocks();
  argv = process.argv;
  logSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined);
  errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
    throw new Exited(code);
  }) as never);
  mockReadLastRun.mockReturnValue({ runId: 'run-1' });
  mockReadVideoQueue.mockReturnValue([queueItem('p1'), queueItem('p2')]);
  mockWriteApproval.mockImplementation(
    (input: { runId: string; approvedVideos: unknown[] }) => ({
      ...input,
      expiresAt: '2026-10-01T21:00:00.000Z',
    }),
  );
});

function runWith(args: string[]): void {
  process.argv = ['node', '/somewhere/else/not-the-entry.js', ...args];
  try {
    main();
  } finally {
    process.argv = argv;
  }
}

function logged(): string {
  return logSpy.mock.calls.map((c: unknown[]) => String(c[0])).join('\n');
}

// ---------------------------------------------------------------------------
// The refusals — the half nothing could reach
// ---------------------------------------------------------------------------

describe('approve main — refusals never write a gate', () => {
  it('exits 1 when no pipeline run has been recorded', () => {
    mockReadLastRun.mockReturnValue(null);
    expect(() => runWith(['p1'])).toThrow(Exited);
  });

  it('writes no gate when no pipeline run has been recorded', () => {
    mockReadLastRun.mockReturnValue(null);
    expect(() => runWith(['p1'])).toThrow();
    expect(mockWriteApproval).not.toHaveBeenCalled();
  });

  it('exits 1 when an id is not in the post_ready queue', () => {
    expect(() => runWith(['p1', 'nope'])).toThrow(Exited);
  });

  // The partial case is the one worth its own test: `p1` resolves and `nope`
  // does not, so a shell that wrote what it could would authorize a real post
  // off a selection the operator mistyped.
  it('writes no gate when only some of the requested ids resolve', () => {
    expect(() => runWith(['p1', 'nope'])).toThrow();
    expect(mockWriteApproval).not.toHaveBeenCalled();
  });

  it('names the unknown ids so the operator can see which one was wrong', () => {
    expect(() => runWith(['p1', 'nope', 'alsonope'])).toThrow();
    expect(errorSpy.mock.calls.map((c: unknown[]) => String(c[0])).join('\n')).toContain(
      'nope, alsonope',
    );
  });
});

// ---------------------------------------------------------------------------
// The write
// ---------------------------------------------------------------------------

describe('approve main — the gate it writes', () => {
  it('records the run id from last-run.json', () => {
    runWith(['p1']);
    expect(mockWriteApproval.mock.calls[0]?.[0]).toMatchObject({ runId: 'run-1' });
  });

  // Provenance is the audit trail's only way to tell a CLI approval from a
  // dashboard one; the dashboard writes its own source.
  it("stamps the approval as source 'cli'", () => {
    runWith(['p1']);
    expect(mockWriteApproval.mock.calls[0]?.[0]).toMatchObject({ source: 'cli' });
  });

  it('approves only the ids the operator named, not the whole queue', () => {
    runWith(['p2']);
    expect(
      (mockWriteApproval.mock.calls[0]?.[0] as { approvedVideos: { videoId: string }[] })
        .approvedVideos.map((v) => v.videoId),
    ).toEqual(['p2']);
  });

  it('preserves request order rather than queue order', () => {
    runWith(['p2', 'p1']);
    expect(
      (mockWriteApproval.mock.calls[0]?.[0] as { approvedVideos: { videoId: string }[] })
        .approvedVideos.map((v) => v.videoId),
    ).toEqual(['p2', 'p1']);
  });

  it('deduplicates a repeated id instead of approving it twice', () => {
    runWith(['p1', 'p1']);
    expect(
      (mockWriteApproval.mock.calls[0]?.[0] as { approvedVideos: unknown[] }).approvedVideos,
    ).toHaveLength(1);
  });

  it('warns about a repeated id rather than dropping it silently', () => {
    runWith(['p1', 'p1']);
    expect(warnSpy.mock.calls.map((c: unknown[]) => String(c[0])).join('\n')).toContain('p1');
  });

  it('reports the expiry the writer returned', () => {
    runWith(['p1']);
    expect(logged()).toContain('2026-10-01T21:00:00.000Z');
  });
});

// ---------------------------------------------------------------------------
// The read-only paths — these must never write
// ---------------------------------------------------------------------------

describe('approve main — read-only paths', () => {
  it('writes no gate when invoked with no arguments', () => {
    runWith([]);
    expect(mockWriteApproval).not.toHaveBeenCalled();
  });

  it('writes no gate for --help', () => {
    runWith(['--help']);
    expect(mockWriteApproval).not.toHaveBeenCalled();
  });

  it('writes no gate for -h', () => {
    runWith(['-h']);
    expect(mockWriteApproval).not.toHaveBeenCalled();
  });

  it('writes no gate for --list', () => {
    runWith(['--list']);
    expect(mockWriteApproval).not.toHaveBeenCalled();
  });

  // A flag the shell does not recognise falls through to the approval branch,
  // where it is an unknown id and therefore refused. Pinned because the
  // alternative — treating it as a no-op — would read as success.
  it('refuses an unrecognised flag rather than ignoring it', () => {
    expect(() => runWith(['--approve-all'])).toThrow(Exited);
  });
});

describe('approve --cancel', () => {
  it('reports a cancellation when one was pending', () => {
    mockCancelApproval.mockReturnValue(true);
    runWith(['--cancel']);
    expect(logged()).toContain('Pending approval cancelled.');
  });

  it('reports nothing to cancel when none was pending', () => {
    mockCancelApproval.mockReturnValue(false);
    runWith(['--cancel']);
    expect(logged()).toContain('No pending approval to cancel.');
  });

  it('writes no gate', () => {
    mockCancelApproval.mockReturnValue(true);
    runWith(['--cancel']);
    expect(mockWriteApproval).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// listQueue — what the help text tells the operator to trust
// ---------------------------------------------------------------------------

describe('listQueue', () => {
  // The refusal message says 'Run "tsx scripts/approve.ts --list" to see valid
  // ids', so the ids this prints have to be the ids `main` accepts. `videoId`
  // joins on `productId` by design (approve-cli.ts), which is why printing
  // productId is correct and not a mismatch.
  it('prints the productId, which is the id the approval joins on', () => {
    listQueue();
    expect(logged()).toContain('p1');
  });

  it('prints the current run id', () => {
    listQueue();
    expect(logged()).toContain('run-1');
  });

  it('says so when no pipeline run has been recorded', () => {
    mockReadLastRun.mockReturnValue(null);
    listQueue();
    expect(logged()).toContain('(no pipeline run found)');
  });

  it('says so when the queue is empty', () => {
    mockReadVideoQueue.mockReturnValue([]);
    listQueue();
    expect(logged()).toContain('No post_ready videos in the queue.');
  });

  it('truncates a long product name rather than flooding the terminal', () => {
    mockReadVideoQueue.mockReturnValue([queueItem('p1', 'N'.repeat(200))]);
    listQueue();
    expect(logged()).not.toContain('N'.repeat(61));
  });
});

describe('printUsage', () => {
  // The window is read from the approval module rather than restated, so the
  // help text cannot drift from the gate's real lifetime.
  it('reports the approval window from the approval module', () => {
    printUsage();
    expect(logged()).toContain('12h');
  });

  it('states that approval is granular', () => {
    printUsage();
    expect(logged()).toContain('no "approve all"');
  });

  it('lists the queue, so the ids it tells the operator to pass are shown', () => {
    printUsage();
    expect(logged()).toContain('p1');
  });
});
