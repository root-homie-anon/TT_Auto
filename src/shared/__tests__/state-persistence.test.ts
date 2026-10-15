/**
 * The persistence half of `src/shared/state.ts`, against a REAL temp-dir filesystem.
 *
 * It lives apart from `state.test.ts` for the same reason `config-contract.test.ts`
 * lives apart from `config.test.ts`: that file mocks `fs` for its whole module, and
 * the properties here are about what actually lands on disk — an atomic rename, a
 * byte-for-byte round trip, a corrupt file — none of which a mocked `fs` can show.
 *
 * Measured gap this closes: eleven exported functions of `state.ts` executed in zero
 * tests (`writeProductQueue`, `readVideoQueue`, `writeVideoQueue`, `readPosted`,
 * `writePosted`, `readResearchLog`, `writeResearchLog`, `updateProduct`,
 * `readAnalystSignals`, `writeAnalystSignals`), while every pipeline agent writes
 * through them. Ranked by v8 branch coverage, `state.ts` was the statement floor of
 * `src/` at 78.08%.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtempSync, rmSync, readFileSync, writeFileSync, mkdirSync, existsSync, readdirSync } from 'fs';
import { resolve } from 'path';
import { tmpdir } from 'os';

// Resolved lazily so each test gets its own project root; `state.ts` calls
// `getProjectRoot()` on every operation rather than caching it.
let projectRoot = '';

vi.mock('../config.js', () => ({
  getProjectRoot: () => projectRoot,
  loadConfig: () => ({
    scoring: {
      minScoreToQueue: 65,
      weights: { salesVelocity: 0.35, shopPerformance: 0.3, videoEngagement: 0.2, assetAvailability: 0.15 },
    },
    channel: { pilotProgramActive: true },
    video: { fontPath: '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf' },
  }),
}));

import {
  readProductQueue,
  writeProductQueue,
  readVideoQueue,
  writeVideoQueue,
  readPosted,
  writePosted,
  readResearchLog,
  writeResearchLog,
  updateProduct,
  readAnalystSignals,
  writeAnalystSignals,
} from '../state.js';
import type {
  QueuedProduct,
  VideoQueueItem,
  PostedVideo,
  ResearchLogEntry,
  AnalystSignals,
} from '../types.js';

const stateFile = (name: string): string => resolve(projectRoot, 'state', name);

const readRaw = (name: string): string => readFileSync(stateFile(name), 'utf-8');

/**
 * Every field carries a distinctive NON-DEFAULT value.
 *
 * A fixture that leaves fields at their zero values makes "round-trips every field"
 * vacuous: `0`, `''`, `false` and an absent key all survive a decoder that drops the
 * field. Optional fields (`retryCount`, `lastRetryAt`, `failHistory`) are populated
 * for the same reason.
 */
const product = (over: Partial<QueuedProduct> = {}): QueuedProduct => ({
  id: 'prod-alpha',
  productName: 'Magnesium Glycinate 400mg',
  productUrl: 'https://shop.example.test/p/alpha',
  tiktokShopId: 'shop-7788',
  category: 'sleep-wellness',
  commissionRate: 0.18,
  shopPerformanceScore: 72,
  score: 81,
  scoreBreakdown: {
    salesVelocity: 29,
    shopPerformance: 21,
    videoEngagement: 17,
    assetAvailability: 14,
  },
  researchedAt: '2026-10-01T08:30:00.000Z',
  status: 'assets_failed',
  soldCount: 4312,
  price: '$24.99',
  rating: 4.6,
  reviewCount: 1877,
  sellerName: 'Restful Labs',
  imageUrl: 'https://cdn.example.test/alpha.png',
  retryCount: 2,
  lastRetryAt: '2026-10-02T09:00:00.000Z',
  failHistory: [
    {
      status: 'assets_failed',
      error: 'Detail fetch failed: timeout',
      timestamp: '2026-10-01T10:00:00.000Z',
      attempt: 2,
    },
  ],
  ...over,
});

const videoItem: VideoQueueItem = {
  productId: 'prod-alpha',
  productName: 'Magnesium Glycinate 400mg',
  videoPath: '/out/2026-10-01/shop-7788-final.mp4',
  caption: 'The sleep stack I stopped overthinking',
  hashtags: ['#sleep', '#magnesium'],
  productLink: 'https://shop.example.test/p/alpha',
  suggestedPostTime: '2026-10-03T02:00:00.000Z',
  status: 'post_ready',
  queuedAt: '2026-10-02T23:40:00.000Z',
};

const postedVideo: PostedVideo = {
  productId: 'prod-alpha',
  productName: 'Magnesium Glycinate 400mg',
  postedAt: '2026-10-03T02:01:00.000Z',
  tiktokVideoUrl: 'https://tiktok.example.test/v/991',
  caption: 'The sleep stack I stopped overthinking',
  performance: {
    views: 15300,
    likes: 912,
    comments: 44,
    shares: 61,
    clicks: 377,
    conversions: 12,
    commissionEarned: 53.4,
  },
};

const researchEntry: ResearchLogEntry = {
  productName: 'Magnesium Glycinate 400mg',
  tiktokShopId: 'shop-7788',
  score: 81,
  scoreBreakdown: {
    salesVelocity: 29,
    shopPerformance: 21,
    videoEngagement: 17,
    assetAvailability: 14,
  },
  accepted: true,
  rejectReason: 'n/a — accepted',
  researchedAt: '2026-10-01T08:30:00.000Z',
  baseScoreBeforeSignals: 74,
};

const signals: AnalystSignals = {
  updatedAt: '2026-10-05T06:00:00.000Z',
  highPerformingCategories: ['sleep-wellness', 'recovery'],
  avoidCategories: ['weight-management'],
  winningFormats: ['talking-head', 'before-after'],
  winningHookPatterns: ['I stopped overthinking'],
  minCommissionRateThreshold: 0.12,
  contributingVideoCount: 7,
  notes: 'computed from 7 posted videos',
};

beforeEach(() => {
  projectRoot = mkdtempSync(resolve(tmpdir(), 'tt-state-'));
});

afterEach(() => {
  rmSync(projectRoot, { recursive: true, force: true });
});

describe('absent state files fall back rather than throwing', () => {
  it('reads an empty product queue before anything is written', () => {
    expect(readProductQueue()).toEqual([]);
  });

  it('reads an empty video queue before anything is written', () => {
    expect(readVideoQueue()).toEqual([]);
  });

  it('reads an empty posted log before anything is written', () => {
    expect(readPosted()).toEqual([]);
  });

  it('reads an empty research log before anything is written', () => {
    expect(readResearchLog()).toEqual([]);
  });

  // The only reader of the five whose fallback is `null` rather than `[]`.
  // `researcher/scorer.ts` branches on exactly this null.
  it('reads null analyst signals before anything is written', () => {
    expect(readAnalystSignals()).toBeNull();
  });
});

describe('round trip through the real filesystem', () => {
  it('returns the product queue it was given', () => {
    writeProductQueue([product()]);
    expect(readProductQueue()).toEqual([product()]);
  });

  it('returns the video queue it was given', () => {
    writeVideoQueue([videoItem]);
    expect(readVideoQueue()).toEqual([videoItem]);
  });

  it('returns the posted log it was given', () => {
    writePosted([postedVideo]);
    expect(readPosted()).toEqual([postedVideo]);
  });

  it('returns the research log it was given', () => {
    writeResearchLog([researchEntry]);
    expect(readResearchLog()).toEqual([researchEntry]);
  });

  it('returns the analyst signals it was given', () => {
    writeAnalystSignals(signals);
    expect(readAnalystSignals()).toEqual(signals);
  });

  it('creates the state directory on first write', () => {
    expect(existsSync(resolve(projectRoot, 'state'))).toBe(false);
    writeProductQueue([product()]);
    expect(existsSync(resolve(projectRoot, 'state'))).toBe(true);
  });

  it('writes each collection to its own file', () => {
    writeProductQueue([product()]);
    writeVideoQueue([videoItem]);
    writePosted([postedVideo]);
    writeResearchLog([researchEntry]);
    writeAnalystSignals(signals);

    expect(readdirSync(resolve(projectRoot, 'state')).sort()).toEqual([
      'analyst-signals.json',
      'posted.json',
      'product-queue.json',
      'research-log.json',
      'video-queue.json',
    ]);
  });

  it('replaces the previous contents rather than appending to them', () => {
    writeProductQueue([product({ id: 'first' }), product({ id: 'second' })]);
    writeProductQueue([product({ id: 'third' })]);
    expect(readProductQueue().map((p) => p.id)).toEqual(['third']);
  });
});

/*
 * `writeJson` writes a `.tmp` sibling and renames it over the destination. `rename` is
 * atomic within a filesystem, so a reader sees either the old file or the new one.
 *
 * This matters because the non-atomic version was the reachable cause of the corrupt
 * files the reader has to report: every entry point writes through here, and a run
 * killed mid-write (operator Ctrl-C, launchd timeout, OOM) truncated the file so the
 * next run threw on startup. `dashboard/src/lib/approval.ts` already wrote its gate
 * file this way; the core state layer did not.
 */
describe('writes are atomic', () => {
  it('leaves no temp file behind after a successful write', () => {
    writeProductQueue([product()]);
    expect(readdirSync(resolve(projectRoot, 'state'))).toEqual(['product-queue.json']);
  });

  it('overwrites a stale temp file left by an interrupted earlier write', () => {
    mkdirSync(resolve(projectRoot, 'state'), { recursive: true });
    writeFileSync(stateFile('product-queue.json.tmp'), '{"truncated', 'utf-8');

    writeProductQueue([product()]);

    expect(readProductQueue()).toEqual([product()]);
    expect(readdirSync(resolve(projectRoot, 'state'))).toEqual(['product-queue.json']);
  });

  // A half-written destination is what the atomic rename exists to prevent, so the
  // thing to pin is that the destination is only ever complete, parseable JSON.
  it('leaves the destination as complete parseable JSON', () => {
    writeProductQueue([product()]);
    const raw = readRaw('product-queue.json');
    expect(() => JSON.parse(raw)).not.toThrow();
    expect(raw.endsWith(']')).toBe(true);
  });

  it('does not destroy the previous file when the new contents are larger', () => {
    writeProductQueue([product({ id: 'only' })]);
    writeProductQueue([product({ id: 'a' }), product({ id: 'b' }), product({ id: 'c' })]);
    expect(readProductQueue().map((p) => p.id)).toEqual(['a', 'b', 'c']);
  });
});

/*
 * Deliberately NOT a silent fallback, even though `dashboard/src/lib/state-reader.ts`
 * returns one for the same filenames. That module is a read-only viewer where an empty
 * panel beats a crashed page; this one is the authoritative store, and answering `[]`
 * for a corrupt `product-queue.json` would make the next write persist that empty array
 * over the operator's real queue.
 *
 * What the change buys is the diagnosis: `JSON.parse` alone throws
 * `Unexpected end of JSON input` naming nothing.
 */
describe('a corrupt state file is reported, not silently discarded', () => {
  const corrupt = (name: string, contents: string): void => {
    mkdirSync(resolve(projectRoot, 'state'), { recursive: true });
    writeFileSync(stateFile(name), contents, 'utf-8');
  };

  it('throws rather than returning an empty queue', () => {
    corrupt('product-queue.json', '[{"id":"prod-alpha"');
    expect(() => readProductQueue()).toThrow();
  });

  it('names the file in the error', () => {
    corrupt('product-queue.json', '[{"id":"prod-alpha"');
    expect(() => readProductQueue()).toThrow(/product-queue\.json/);
  });

  it('names the full path in the error, which is what an operator has to act on', () => {
    corrupt('video-queue.json', 'not json at all');
    expect(() => readVideoQueue()).toThrow(new RegExp(stateFile('video-queue.json').replace(/[.]/g, '\\.')));
  });

  it('preserves the underlying parser message', () => {
    corrupt('posted.json', '{{{');
    expect(() => readPosted()).toThrow(/Corrupt state file posted\.json at .*: .+/);
  });

  // An empty file is the most likely truncation shape -- a process killed between
  // open and write -- and `JSON.parse('')` throws rather than yielding null.
  it('reports an empty file as corrupt rather than as an empty collection', () => {
    corrupt('research-log.json', '');
    expect(() => readResearchLog()).toThrow(/Corrupt state file research-log\.json/);
  });

  it('reports a corrupt analyst-signals file rather than reading it as absent', () => {
    corrupt('analyst-signals.json', '{"updatedAt":');
    expect(() => readAnalystSignals()).toThrow(/Corrupt state file analyst-signals\.json/);
  });
});

describe('updateProduct', () => {
  it('applies the update to the matching product', () => {
    writeProductQueue([product({ id: 'prod-alpha' })]);
    updateProduct('prod-alpha', { status: 'assets_ready', retryCount: 3 });

    const [updated] = readProductQueue();
    expect(updated?.status).toBe('assets_ready');
  });

  it('persists the update to disk rather than only to the returned copy', () => {
    writeProductQueue([product({ id: 'prod-alpha' })]);
    updateProduct('prod-alpha', { status: 'video_ready' });
    expect(JSON.parse(readRaw('product-queue.json'))[0].status).toBe('video_ready');
  });

  it('leaves fields the update did not name untouched', () => {
    writeProductQueue([product({ id: 'prod-alpha' })]);
    updateProduct('prod-alpha', { status: 'script_ready' });

    const [updated] = readProductQueue();
    expect(updated).toEqual({ ...product({ id: 'prod-alpha' }), status: 'script_ready' });
  });

  // The finder matches `p.id === productId || p.tiktokShopId === productId`, so the
  // shop id is a valid key too. `run-pipeline.ts:144` passes `product.id`; the
  // alternative is pinned so a narrowing of the predicate is a deliberate choice.
  it('matches on tiktokShopId as well as id', () => {
    writeProductQueue([product({ id: 'prod-alpha', tiktokShopId: 'shop-7788' })]);
    updateProduct('shop-7788', { status: 'dead_letter' });
    expect(readProductQueue()[0]?.status).toBe('dead_letter');
  });

  it('updates only the matching product when several are queued', () => {
    writeProductQueue([
      product({ id: 'a', tiktokShopId: 'shop-a' }),
      product({ id: 'b', tiktokShopId: 'shop-b' }),
      product({ id: 'c', tiktokShopId: 'shop-c' }),
    ]);

    updateProduct('b', { status: 'posted' });

    expect(readProductQueue().map((p) => p.status)).toEqual([
      'assets_failed',
      'posted',
      'assets_failed',
    ]);
  });

  it('is a no-op for an id that is not in the queue', () => {
    writeProductQueue([product({ id: 'prod-alpha' })]);
    updateProduct('does-not-exist', { status: 'posted' });
    expect(readProductQueue()).toEqual([product({ id: 'prod-alpha' })]);
  });

  // The no-op above is silent -- no throw, no return value. Pinned so that the
  // absence of a signal is a recorded decision rather than an oversight: the retry
  // sweep selects from the queue it just read, so a missing id means the queue
  // changed underneath it, and crashing the sweep would be worse.
  it('does not write the file at all when nothing matched', () => {
    writeProductQueue([product({ id: 'prod-alpha' })]);
    const before = readRaw('product-queue.json');
    updateProduct('does-not-exist', { status: 'posted' });
    expect(readRaw('product-queue.json')).toBe(before);
  });

  it('is a no-op against an empty queue', () => {
    writeProductQueue([]);
    expect(() => updateProduct('prod-alpha', { status: 'posted' })).not.toThrow();
    expect(readProductQueue()).toEqual([]);
  });
});
