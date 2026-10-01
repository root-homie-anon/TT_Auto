import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// ---------------------------------------------------------------------------
// The first test file for `scripts/run-researcher.ts`. Like the other entry
// points it was untestable rather than untested: `main()` ran at import time,
// so importing it to reach that symbol would have performed a real research run
// AND overwritten `last-run.json`.
//
// `writeLastRun` is the only writer of the record that `check-queue.ts` prints
// as "Last run" and that the dashboard reads, and it is written on BOTH paths.
// So the properties worth pinning are about that record rather than about the
// research: that a failure is recorded at all (an early return would leave the
// operator looking at the *previous* run's success), that the two paths are
// distinguishable by `currentStage`, and that a failure exits non-zero so cron
// can see it.
//
// One asymmetry is deliberate and is pinned here so a future change has to
// argue with it: the failure record reports `productsFound: 0`. That is this
// script's return value, not the state of the product queue — `runResearcher()`
// has already written whatever it queued before it threw. Reporting a count on
// the failure path would be a claim this script is not in a position to make.
//
// Boundary mocks only: the researcher and the state writer.
// ---------------------------------------------------------------------------

const { mockRunResearcher, mockWriteLastRun } = vi.hoisted(() => ({
  mockRunResearcher: vi.fn(),
  mockWriteLastRun: vi.fn(),
}));

vi.mock('../../src/researcher/index.js', () => ({ runResearcher: mockRunResearcher }));
vi.mock('../../src/shared/state.js', () => ({ writeLastRun: mockWriteLastRun }));

import { main } from '../run-researcher.js';

interface LastRun {
  productsFound: number;
  videosProduced: number;
  errors: string[];
  currentStage: string;
}

function recorded(): LastRun {
  return mockWriteLastRun.mock.calls.at(-1)?.[0] as LastRun;
}

function product(id: string, score = 80) {
  return {
    id,
    productName: `Product ${id}`,
    score,
    price: '$20',
    soldCount: 1234,
  };
}

class ExitCalled extends Error {
  constructor(readonly code: number | undefined) {
    super(`process.exit(${code})`);
  }
}

let exitSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  exitSpy = vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
    throw new ExitCalled(code);
  }) as never);
  mockRunResearcher.mockResolvedValue([]);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('run-researcher success path', () => {
  it('records the number of products the researcher queued', async () => {
    mockRunResearcher.mockResolvedValue([product('a'), product('b')]);
    await main();
    expect(recorded().productsFound).toBe(2);
  });

  it('marks the run done', async () => {
    await main();
    expect(recorded().currentStage).toBe('done');
  });

  it('records no errors', async () => {
    await main();
    expect(recorded().errors).toEqual([]);
  });

  // This script queues products; it produces no videos. A non-zero count here
  // would make the dashboard attribute the pipeline's video output to a
  // research-only run.
  it('claims no videos produced', async () => {
    mockRunResearcher.mockResolvedValue([product('a')]);
    await main();
    expect(recorded().videosProduced).toBe(0);
  });

  it('does not exit non-zero', async () => {
    await main();
    expect(exitSpy).not.toHaveBeenCalled();
  });

  it('lists each queued product', async () => {
    const logSpy = vi.spyOn(console, 'log');
    mockRunResearcher.mockResolvedValue([product('a'), product('b')]);
    await main();
    const out = logSpy.mock.calls.map((c: unknown[]) => c.map(String).join(' ')).join('\n');
    expect(out).toContain('Product b');
  });
});

describe('run-researcher failure path', () => {
  // The property that matters most: a thrown research run must still write a
  // record. Without it, "Last run" keeps describing the previous SUCCESS, so a
  // week of failures reads as a week of nothing having been attempted.
  it('still records the run when the researcher throws', async () => {
    mockRunResearcher.mockRejectedValue(new Error('fastmoss rate limited'));
    await expect(main()).rejects.toThrow(ExitCalled);
    expect(mockWriteLastRun).toHaveBeenCalledTimes(1);
  });

  it('marks the run failed', async () => {
    mockRunResearcher.mockRejectedValue(new Error('fastmoss rate limited'));
    await expect(main()).rejects.toThrow(ExitCalled);
    expect(recorded().currentStage).toBe('failed');
  });

  it('records the failure message so the operator can see the cause', async () => {
    mockRunResearcher.mockRejectedValue(new Error('fastmoss rate limited'));
    await expect(main()).rejects.toThrow(ExitCalled);
    expect(recorded().errors).toEqual(['fastmoss rate limited']);
  });

  // Deliberate: the count describes this script's result, not the queue.
  // `runResearcher` may have queued products before throwing.
  it('reports no products found rather than guessing at a partial count', async () => {
    mockRunResearcher.mockRejectedValue(new Error('fastmoss rate limited'));
    await expect(main()).rejects.toThrow(ExitCalled);
    expect(recorded().productsFound).toBe(0);
  });

  it('exits non-zero so cron sees the failure', async () => {
    mockRunResearcher.mockRejectedValue(new Error('fastmoss rate limited'));
    await expect(main()).rejects.toThrow(ExitCalled);
    expect(exitSpy).toHaveBeenCalledWith(1);
  });

  // A throw of something that is not an Error must still produce a readable
  // record rather than the string "[object Object]" or an empty message.
  it('records a non-Error rejection as its string form', async () => {
    mockRunResearcher.mockRejectedValue('socket hang up');
    await expect(main()).rejects.toThrow(ExitCalled);
    expect(recorded().errors).toEqual(['socket hang up']);
  });

  it('writes the failure record before exiting', async () => {
    const order: string[] = [];
    mockWriteLastRun.mockImplementation(() => {
      order.push('write');
    });
    exitSpy.mockImplementation(((code?: number) => {
      order.push('exit');
      throw new ExitCalled(code);
    }) as never);
    mockRunResearcher.mockRejectedValue(new Error('boom'));
    await expect(main()).rejects.toThrow(ExitCalled);
    expect(order).toEqual(['write', 'exit']);
  });
});
