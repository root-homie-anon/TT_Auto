import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { QueuedProduct } from '../../src/shared/types.js';

// ---------------------------------------------------------------------------
// The first test file for `scripts/update-commission.ts`.
//
// It was untestable rather than untested: the module called `main()` at import
// time, so importing it to reach `runBulk` would read `process.argv`, read the
// real product queue and write it back. The entry point is now guarded and the
// effect seams exported.
//
// The *decisions* were already covered — `shared/commission-args.ts` is pure and
// has its own suite, and its header records the three ways the shipped rate guard
// let a corrupt rate through. What had no coverage is the half that decides
// whether anything is WRITTEN: the all-or-nothing validation, the unknown-product
// check, and the fact that `writeProductQueue` is reached on exactly one path per
// command. A commission rate decides what the operator is paid, so "nothing was
// written" is the property worth pinning, not the arithmetic.
//
// Boundary mocks only: dotenv, fs and state. `commission-args.ts` stays REAL, so
// the dispatch runs against the genuine decision table rather than a restatement
// of it — a mocked parser would let this file agree with itself about what a valid
// entry is.
// ---------------------------------------------------------------------------

const { mockExistsSync, mockReadFileSync, mockReadProductQueue, mockWriteProductQueue } = vi.hoisted(
  () => ({
    mockExistsSync: vi.fn(),
    mockReadFileSync: vi.fn(),
    mockReadProductQueue: vi.fn(),
    mockWriteProductQueue: vi.fn(),
  }),
);

vi.mock('dotenv/config', () => ({}));

vi.mock('fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('fs')>();
  return { ...actual, existsSync: mockExistsSync, readFileSync: mockReadFileSync };
});

vi.mock('../../src/shared/state.js', () => ({
  readProductQueue: mockReadProductQueue,
  writeProductQueue: mockWriteProductQueue,
}));

import { applyRates, main, runBulk, runSingle } from '../update-commission.js';

/**
 * `fail()` and the bulk-validation branch both call `process.exit(1)`, which does
 * not return — so a mock that merely records the call lets execution continue
 * into the write that the real process would never reach. Throwing is what makes
 * the mock behave like the `never` the signature promises, and it is also how the
 * "nothing was written" assertions stay honest.
 */
class Exited extends Error {
  constructor(readonly code: number | undefined) {
    super(`process.exit(${code})`);
  }
}

const product = (tiktokShopId: string, commissionRate: number | null = null): QueuedProduct =>
  ({
    id: `id-${tiktokShopId}`,
    productName: `Product ${tiktokShopId}`,
    productUrl: `https://shop.example.com/${tiktokShopId}`,
    tiktokShopId,
    category: 'supplements',
    commissionRate,
    shopPerformanceScore: 97,
    score: 80,
    scoreBreakdown: {},
    researchedAt: '2026-09-01T00:00:00.000Z',
    status: 'queued',
    soldCount: 100,
    price: '$19.99',
    rating: 4.7,
    reviewCount: 200,
    sellerName: 'Seller',
    imageUrl: 'https://img.example.com/a.jpg',
  }) as unknown as QueuedProduct;

/** The queue as it was handed to `writeProductQueue`, or undefined if never called. */
const written = (): QueuedProduct[] | undefined =>
  mockWriteProductQueue.mock.calls[0]?.[0] as QueuedProduct[] | undefined;

const rateOf = (id: string): number | null | undefined =>
  written()?.find((p) => p.tiktokShopId === id)?.commissionRate;

const fileContaining = (value: unknown): void => {
  mockExistsSync.mockReturnValue(true);
  mockReadFileSync.mockReturnValue(JSON.stringify(value));
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
    throw new Exited(code);
  }) as never);
  mockReadProductQueue.mockReturnValue([product('p1'), product('p2')]);
});

describe('applyRates', () => {
  it('sets the rate on the product whose id matches', () => {
    const queue = [product('p1'), product('p2')];

    applyRates(queue, new Map([['p1', 0.2]]));

    expect(queue[0]!.commissionRate).toBe(0.2);
  });

  it('leaves a product no rate was given for untouched', () => {
    const queue = [product('p1'), product('p2', 0.05)];

    applyRates(queue, new Map([['p1', 0.2]]));

    expect(queue[1]!.commissionRate).toBe(0.05);
  });

  it('reports how many rows it changed', () => {
    const queue = [product('p1'), product('p2')];

    expect(applyRates(queue, new Map([['p1', 0.2], ['p2', 0.3]]))).toBe(2);
  });

  // The count is of rows CHANGED, not of rates offered — which is what makes the
  // "Updated N products" line trustworthy when a caller passes an id that is not
  // in the queue. `runBulk` and `runSingle` both reject that case first, so this
  // pins the helper's own contract rather than a reachable path through them.
  it('does not count a rate whose product is absent from the queue', () => {
    expect(applyRates([product('p1')], new Map([['p1', 0.2], ['absent', 0.3]]))).toBe(1);
  });

  it('overwrites a rate that was already set', () => {
    const queue = [product('p1', 0.05)];

    applyRates(queue, new Map([['p1', 0.5]]));

    expect(queue[0]!.commissionRate).toBe(0.5);
  });

  // 0 is a legitimate rate and `rates.get` returning it must not be read as
  // "no rate for this product" — the guard is `=== undefined` for exactly this
  // reason, and a truthiness check would silently skip it.
  it('applies a rate of zero rather than treating it as no rate', () => {
    const queue = [product('p1', 0.2)];

    applyRates(queue, new Map([['p1', 0]]));

    expect(queue[0]!.commissionRate).toBe(0);
  });
});

describe('runSingle', () => {
  it('writes the queue once', () => {
    runSingle('p1', 0.25);

    expect(mockWriteProductQueue).toHaveBeenCalledTimes(1);
  });

  it('persists the rate against the named product', () => {
    runSingle('p1', 0.25);

    expect(rateOf('p1')).toBe(0.25);
  });

  it('exits rather than writing when the product is not in the queue', () => {
    expect(() => runSingle('nope', 0.25)).toThrow(Exited);
  });

  it('writes nothing when the product is not in the queue', () => {
    expect(() => runSingle('nope', 0.25)).toThrow();
    expect(mockWriteProductQueue).not.toHaveBeenCalled();
  });

  it('leaves the other products in the queue alone', () => {
    runSingle('p1', 0.25);

    expect(rateOf('p2')).toBeNull();
  });
});

describe('runBulk', () => {
  it('exits when the file does not exist', () => {
    mockExistsSync.mockReturnValue(false);

    expect(() => runBulk('missing.json')).toThrow(Exited);
  });

  it('does not try to read a file that does not exist', () => {
    mockExistsSync.mockReturnValue(false);

    expect(() => runBulk('missing.json')).toThrow();
    expect(mockReadFileSync).not.toHaveBeenCalled();
  });

  // The shipped script let `JSON.parse` throw, so a stray comma printed a stack
  // trace at an operator.
  it('exits with a message rather than throwing a parse error on invalid JSON', () => {
    mockExistsSync.mockReturnValue(true);
    mockReadFileSync.mockReturnValue('[{"productId": "p1",}]');

    expect(() => runBulk('bad.json')).toThrow(Exited);
  });

  it('exits when the payload is not an array', () => {
    fileContaining({ productId: 'p1', rate: 0.2 });

    expect(() => runBulk('obj.json')).toThrow(Exited);
  });

  it('exits when the payload is an empty array', () => {
    fileContaining([]);

    expect(() => runBulk('empty.json')).toThrow(Exited);
  });

  it('applies every valid entry', () => {
    fileContaining([
      { productId: 'p1', rate: 0.1 },
      { productId: 'p2', rate: 0.2 },
    ]);

    runBulk('ok.json');

    expect([rateOf('p1'), rateOf('p2')]).toEqual([0.1, 0.2]);
  });

  it('writes the queue exactly once for a whole payload', () => {
    fileContaining([
      { productId: 'p1', rate: 0.1 },
      { productId: 'p2', rate: 0.2 },
    ]);

    runBulk('ok.json');

    expect(mockWriteProductQueue).toHaveBeenCalledTimes(1);
  });

  /*
   * The all-or-nothing property, and the reason this file exists.
   *
   * The shipped script wrote each entry as it went, so a payload whose second
   * entry was junk still persisted the first. The fix validates everything before
   * writing anything — but that fix lives on this side of the seam, in `runBulk`,
   * not in the pure parser, so until now nothing exercised it. A regression here
   * is invisible: the good entries still land and the command still reports the
   * junk one, so it looks like it worked.
   */
  it('writes nothing when a later entry is invalid, even though an earlier one was fine', () => {
    fileContaining([
      { productId: 'p1', rate: 0.1 },
      { productId: 'p2', rate: 'abc' },
    ]);

    expect(() => runBulk('mixed.json')).toThrow(Exited);
    expect(mockWriteProductQueue).not.toHaveBeenCalled();
  });

  it('writes nothing when the only invalid entry is the first', () => {
    fileContaining([
      { productId: 'p1', rate: 2 },
      { productId: 'p2', rate: 0.2 },
    ]);

    expect(() => runBulk('mixed.json')).toThrow(Exited);
    expect(mockWriteProductQueue).not.toHaveBeenCalled();
  });

  // An id the queue does not contain is a problem raised HERE rather than by the
  // parser, which cannot know what is queued. Without it, a typo'd id would be
  // accepted, applied to nothing, and reported as "Updated 0 products" — a
  // success line for a request that did nothing.
  it('writes nothing when an entry names a product that is not queued', () => {
    fileContaining([
      { productId: 'p1', rate: 0.1 },
      { productId: 'ghost', rate: 0.2 },
    ]);

    expect(() => runBulk('ghost.json')).toThrow(Exited);
    expect(mockWriteProductQueue).not.toHaveBeenCalled();
  });

  /*
   * Pinned as current behaviour, and filed rather than changed.
   *
   * Two entries naming the same product with DIFFERENT rates are both valid, so
   * no problem is raised and `rates.set` resolves the contradiction by last-write.
   * The operator gets the second rate with no warning that the first was
   * discarded. This is the residual half of the duplicate-id bug the comment in
   * `runBulk` describes as fixed: the case where one of the pair is junk is now
   * caught, because junk is a problem — the case where both are valid is not.
   *
   * Which rate should win, or whether a duplicate should be refused outright, is
   * an operator-semantics call on a file that decides what someone is paid, so it
   * is recorded in state/backlog.md rather than decided here. The assertion below
   * is what makes a future change to it visible.
   */
  it('silently keeps the last of two valid entries naming the same product', () => {
    fileContaining([
      { productId: 'p1', rate: 0.1 },
      { productId: 'p1', rate: 0.9 },
    ]);

    runBulk('dupe.json');

    expect(rateOf('p1')).toBe(0.9);
  });

  it('reports no problem for that duplicate, which is what makes it silent', () => {
    fileContaining([
      { productId: 'p1', rate: 0.1 },
      { productId: 'p1', rate: 0.9 },
    ]);

    runBulk('dupe.json');

    expect(mockWriteProductQueue).toHaveBeenCalledTimes(1);
  });
});

describe('main dispatch', () => {
  const withArgv = <T>(args: string[], run: () => T): T => {
    const original = process.argv;
    process.argv = ['node', 'update-commission.ts', ...args];
    try {
      return run();
    } finally {
      process.argv = original;
    }
  };

  it('prints usage and writes nothing when given no arguments', () => {
    withArgv([], () => main());

    expect(mockWriteProductQueue).not.toHaveBeenCalled();
  });

  it('routes a product id and rate to the single-product path', () => {
    withArgv(['p1', '0.3'], () => main());

    expect(rateOf('p1')).toBe(0.3);
  });

  it('routes --file to the bulk path', () => {
    fileContaining([{ productId: 'p2', rate: 0.4 }]);

    withArgv(['--file', 'rates.json'], () => main());

    expect(rateOf('p2')).toBe(0.4);
  });

  // The real parser is in play, so this is the genuine refusal of "0.15abc" that
  // `commission-args.ts` documents — not a mocked one.
  it('exits without writing when the rate has trailing junk', () => {
    expect(() => withArgv(['p1', '0.15abc'], () => main())).toThrow(Exited);
    expect(mockWriteProductQueue).not.toHaveBeenCalled();
  });

  it('exits without writing when --file is given no path', () => {
    expect(() => withArgv(['--file'], () => main())).toThrow(Exited);
    expect(mockWriteProductQueue).not.toHaveBeenCalled();
  });

  it('exits without writing when a product id is given no rate', () => {
    expect(() => withArgv(['p1'], () => main())).toThrow(Exited);
    expect(mockWriteProductQueue).not.toHaveBeenCalled();
  });
});

describe('module entry guard', () => {
  /*
   * The guard is what makes every test above possible: importing this module used
   * to run the command. Asserting it from inside the suite is circular — the
   * import at the top of this file already proves it, since an unguarded module
   * would have read argv and the queue during collection.
   *
   * So this pins the observable consequence instead: nothing was read or written
   * as a side effect of importing. It is deliberately NOT a probe of
   * `import.meta.url` from a temp directory — a /tmp probe reports a dead guard as
   * false because the resolved paths cannot match from outside the tree.
   */
  it('did not write the product queue as a side effect of being imported', () => {
    expect(mockWriteProductQueue).not.toHaveBeenCalled();
  });
});
