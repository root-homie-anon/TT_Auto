import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { PostedVideo } from '../../src/shared/types.js';

// ---------------------------------------------------------------------------
// The first test file for `scripts/update-performance.ts`.
//
// It was untestable rather than untested: the module called `main()` at import
// time, so importing it to reach `runBulk` would read `process.argv` and, on the
// usage path, the real posted log. The entry point is now guarded and the three
// effect seams exported.
//
// The *decisions* were already covered — `shared/metrics-args.ts` is pure and has
// its own suite, and its header records the two silent-skip bugs it exists to
// prevent. What had no coverage is the half that decides whether anything is
// WRITTEN, and the exit code the operator's shell sees: the all-or-nothing bulk
// validation, the stale-id count, and the four-way dispatch.
//
// Boundary mocks only: dotenv, fs, state and the analyst write. `metrics-args.ts`
// stays REAL, so the dispatch runs against the genuine decision table rather than
// a restatement of it — a mocked parser would let this file agree with itself
// about what a valid entry is.
// ---------------------------------------------------------------------------

const { mockExistsSync, mockReadFileSync, mockReadPosted, mockUpdatePerformance } = vi.hoisted(
  () => ({
    mockExistsSync: vi.fn(),
    mockReadFileSync: vi.fn(),
    mockReadPosted: vi.fn(),
    mockUpdatePerformance: vi.fn(),
  }),
);

vi.mock('dotenv/config', () => ({}));

vi.mock('fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('fs')>();
  return { ...actual, existsSync: mockExistsSync, readFileSync: mockReadFileSync };
});

vi.mock('../../src/shared/state.js', () => ({
  readPosted: mockReadPosted,
}));

vi.mock('../../src/analyst/index.js', () => ({
  updatePerformance: mockUpdatePerformance,
}));

import { main, printUsage, runBulk } from '../update-performance.js';

/**
 * `process.exit(1)` does not return, so a mock that merely records the call lets
 * execution continue into work the real process would never reach — which would
 * make "nothing was written" assertions pass for the wrong reason. Throwing is
 * what makes the mock behave like the `never` the signature promises.
 */
class Exited extends Error {
  constructor(readonly code: number | undefined) {
    super(`process.exit(${code})`);
  }
}

function postedVideo(overrides: Partial<PostedVideo> = {}): PostedVideo {
  return {
    productId: 'p-1',
    productName: 'Magnesium Glycinate',
    postedAt: '2026-09-01T00:00:00.000Z',
    tiktokVideoUrl: 'https://tiktok.com/@x/video/1',
    caption: 'cap',
    performance: {
      views: 0,
      likes: 0,
      comments: 0,
      shares: 0,
      clicks: 0,
      conversions: 0,
      commissionEarned: 0,
    },
    ...overrides,
  };
}

type ConsoleSpy = ReturnType<typeof vi.fn<(...args: unknown[]) => void>>;

let exitSpy: ReturnType<typeof vi.fn<(code?: number) => never>>;
let logSpy: ConsoleSpy;
let errorSpy: ConsoleSpy;

/** Everything printed to stdout this test, joined — the operator's whole view. */
function stdout(): string {
  return logSpy.mock.calls.map((args: unknown[]) => args.join(' ')).join('\n');
}

function stderr(): string {
  return errorSpy.mock.calls.map((args: unknown[]) => args.join(' ')).join('\n');
}

beforeEach(() => {
  vi.clearAllMocks();
  mockReadPosted.mockReturnValue([]);
  mockUpdatePerformance.mockReturnValue(true);
  exitSpy = vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
    throw new Exited(code);
  }) as never) as unknown as typeof exitSpy;
  logSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined) as unknown as ConsoleSpy;
  errorSpy = vi
    .spyOn(console, 'error')
    .mockImplementation(() => undefined) as unknown as ConsoleSpy;
});

afterEach(() => {
  vi.restoreAllMocks();
});

// ---------------------------------------------------------------------------
// printUsage
// ---------------------------------------------------------------------------

describe('printUsage', () => {
  it('prints the usage text', () => {
    printUsage();

    expect(stdout()).toContain('npm run update-perf');
  });

  it('lists a posted video with its formatted view count', () => {
    mockReadPosted.mockReturnValue([
      postedVideo({ performance: { ...postedVideo().performance, views: 12345 } }),
    ]);

    printUsage();

    expect(stdout()).toContain('12,345 views');
  });

  it('says "no data" for a posted video with no views', () => {
    mockReadPosted.mockReturnValue([postedVideo()]);

    printUsage();

    expect(stdout()).toContain('no data');
  });

  it('names the product so the operator can copy the id', () => {
    mockReadPosted.mockReturnValue([postedVideo({ productId: 'p-42' })]);

    printUsage();

    expect(stdout()).toContain('p-42');
  });

  it('reports an empty posted log rather than an empty list', () => {
    mockReadPosted.mockReturnValue([]);

    printUsage();

    expect(stdout()).toContain('No posted videos yet.');
  });
});

// ---------------------------------------------------------------------------
// runBulk — the half that decides whether anything is written
// ---------------------------------------------------------------------------

describe('runBulk', () => {
  it('exits 1 when the file does not exist', () => {
    mockExistsSync.mockReturnValue(false);

    expect(() => runBulk('missing.json')).toThrow(Exited);
  });

  it('writes nothing when the file does not exist', () => {
    mockExistsSync.mockReturnValue(false);

    expect(() => runBulk('missing.json')).toThrow();

    expect(mockUpdatePerformance).not.toHaveBeenCalled();
  });

  it('names the missing file so the operator can fix the path', () => {
    mockExistsSync.mockReturnValue(false);

    expect(() => runBulk('metrics.json')).toThrow();

    expect(stderr()).toContain('metrics.json');
  });

  it('exits 1 on malformed JSON', () => {
    mockExistsSync.mockReturnValue(true);
    mockReadFileSync.mockReturnValue('{not json');

    expect(() => runBulk('bad.json')).toThrow(Exited);
  });

  it('writes nothing on malformed JSON', () => {
    mockExistsSync.mockReturnValue(true);
    mockReadFileSync.mockReturnValue('{not json');

    expect(() => runBulk('bad.json')).toThrow();

    expect(mockUpdatePerformance).not.toHaveBeenCalled();
  });

  it('rejects a JSON document that is not an array', () => {
    mockExistsSync.mockReturnValue(true);
    mockReadFileSync.mockReturnValue('{"productId":"p-1"}');

    expect(() => runBulk('obj.json')).toThrow(Exited);

    expect(stderr()).toContain('must contain an array');
  });

  // The all-or-nothing property is the reason this function validates before it
  // writes: a half-applied import leaves the posted log in a state no message
  // describes.
  it('writes nothing when a single entry out of many is invalid', () => {
    mockExistsSync.mockReturnValue(true);
    mockReadFileSync.mockReturnValue(
      JSON.stringify([
        { productId: 'p-1', views: 100 },
        { productId: 'p-2', views: 200 },
        { productId: '', views: 300 },
      ]),
    );

    expect(() => runBulk('mixed.json')).toThrow(Exited);

    expect(mockUpdatePerformance).not.toHaveBeenCalled();
  });

  it('reports every invalid entry, not just the first', () => {
    mockExistsSync.mockReturnValue(true);
    mockReadFileSync.mockReturnValue(
      JSON.stringify([{ productId: '' }, { productId: 42 }]),
    );

    expect(() => runBulk('bad-entries.json')).toThrow();

    expect(stderr()).toContain('entry 1');
    expect(stderr()).toContain('entry 2');
  });

  it('says nothing was written when it rejects the file', () => {
    mockExistsSync.mockReturnValue(true);
    mockReadFileSync.mockReturnValue(JSON.stringify([{ productId: '' }]));

    expect(() => runBulk('bad-entries.json')).toThrow();

    expect(stderr()).toContain('Nothing was written');
  });

  // A typo'd metric key is the silent-skip bug metrics-args.ts exists to stop.
  // Asserting it here keeps the script honest about delegating that decision.
  it('rejects a typo\'d metric key rather than importing the file without it', () => {
    mockExistsSync.mockReturnValue(true);
    mockReadFileSync.mockReturnValue(JSON.stringify([{ productId: 'p-1', view: 900 }]));

    expect(() => runBulk('typo.json')).toThrow(Exited);

    expect(mockUpdatePerformance).not.toHaveBeenCalled();
  });

  it('applies every entry of a wholly valid file', () => {
    mockExistsSync.mockReturnValue(true);
    mockReadFileSync.mockReturnValue(
      JSON.stringify([
        { productId: 'p-1', views: 100 },
        { productId: 'p-2', views: 200 },
      ]),
    );

    runBulk('good.json');

    expect(mockUpdatePerformance).toHaveBeenCalledTimes(2);
  });

  it('passes the parsed metrics through for each entry', () => {
    mockExistsSync.mockReturnValue(true);
    mockReadFileSync.mockReturnValue(JSON.stringify([{ productId: 'p-1', views: 100 }]));

    runBulk('good.json');

    expect(mockUpdatePerformance).toHaveBeenCalledWith('p-1', { views: 100 });
  });

  it('reports how many videos were updated', () => {
    mockExistsSync.mockReturnValue(true);
    mockReadFileSync.mockReturnValue(
      JSON.stringify([
        { productId: 'p-1', views: 100 },
        { productId: 'p-2', views: 200 },
      ]),
    );

    runBulk('good.json');

    expect(stdout()).toContain('Updated 2 of 2 videos');
  });

  it('does not exit when every id was found', () => {
    mockExistsSync.mockReturnValue(true);
    mockReadFileSync.mockReturnValue(JSON.stringify([{ productId: 'p-1', views: 1 }]));

    runBulk('good.json');

    expect(exitSpy).not.toHaveBeenCalled();
  });

  // A file of entirely stale ids used to print the same success line as one that
  // worked; the exit code is what a cron caller actually reads.
  it('exits 1 when an id was not in the posted log', () => {
    mockExistsSync.mockReturnValue(true);
    mockReadFileSync.mockReturnValue(JSON.stringify([{ productId: 'gone', views: 1 }]));
    mockUpdatePerformance.mockReturnValue(false);

    expect(() => runBulk('stale.json')).toThrow(Exited);
  });

  it('distinguishes the updated count from the total when some ids are stale', () => {
    mockExistsSync.mockReturnValue(true);
    mockReadFileSync.mockReturnValue(
      JSON.stringify([
        { productId: 'p-1', views: 1 },
        { productId: 'gone', views: 2 },
      ]),
    );
    mockUpdatePerformance.mockImplementation((id: string) => id === 'p-1');

    expect(() => runBulk('partly-stale.json')).toThrow();

    expect(stdout()).toContain('Updated 1 of 2 videos');
  });

  it('uses the singular for exactly one stale id', () => {
    mockExistsSync.mockReturnValue(true);
    mockReadFileSync.mockReturnValue(JSON.stringify([{ productId: 'gone', views: 1 }]));
    mockUpdatePerformance.mockReturnValue(false);

    expect(() => runBulk('stale.json')).toThrow();

    expect(stderr()).toContain('1 product id was not in the posted log');
  });

  it('uses the plural for more than one stale id', () => {
    mockExistsSync.mockReturnValue(true);
    mockReadFileSync.mockReturnValue(
      JSON.stringify([
        { productId: 'gone-1', views: 1 },
        { productId: 'gone-2', views: 2 },
      ]),
    );
    mockUpdatePerformance.mockReturnValue(false);

    expect(() => runBulk('stale.json')).toThrow();

    expect(stderr()).toContain('2 product ids were not in the posted log');
  });
});

// ---------------------------------------------------------------------------
// main — the four-way dispatch, driven through the real parser
// ---------------------------------------------------------------------------

describe('main', () => {
  function withArgv(args: string[], run: () => void): void {
    const original = process.argv;
    process.argv = ['node', 'update-performance.ts', ...args];
    try {
      run();
    } finally {
      process.argv = original;
    }
  }

  it('prints usage when given no arguments', () => {
    withArgv([], () => main());

    expect(stdout()).toContain('npm run update-perf');
  });

  it('prints usage for --help', () => {
    withArgv(['--help'], () => main());

    expect(stdout()).toContain('npm run update-perf');
  });

  it('writes nothing on the usage path', () => {
    withArgv(['--help'], () => main());

    expect(mockUpdatePerformance).not.toHaveBeenCalled();
  });

  it('exits 1 on an unparseable command line', () => {
    withArgv(['--views'], () => {
      expect(() => main()).toThrow(Exited);
    });
  });

  it('points at --help when it rejects the command line', () => {
    withArgv(['--views'], () => {
      expect(() => main()).toThrow();
    });

    expect(stderr()).toContain('--help');
  });

  it('routes --file to the bulk path', () => {
    mockExistsSync.mockReturnValue(true);
    mockReadFileSync.mockReturnValue(JSON.stringify([{ productId: 'p-1', views: 5 }]));

    withArgv(['--file', 'metrics.json'], () => main());

    expect(mockReadFileSync).toHaveBeenCalledWith('metrics.json', 'utf-8');
  });

  it('applies a single-product update from the flags', () => {
    withArgv(['p-1', '--views', '900'], () => main());

    expect(mockUpdatePerformance).toHaveBeenCalledWith('p-1', { views: 900 });
  });

  it('does not exit when the single-product update lands', () => {
    withArgv(['p-1', '--views', '900'], () => main());

    expect(exitSpy).not.toHaveBeenCalled();
  });

  // The exit code is the only signal a scripted caller gets that the id was wrong.
  it('exits 1 when the single product id is not in the posted log', () => {
    mockUpdatePerformance.mockReturnValue(false);

    withArgv(['nope', '--views', '900'], () => {
      expect(() => main()).toThrow(Exited);
    });
  });
});
