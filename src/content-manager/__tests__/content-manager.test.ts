import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { resolve } from 'node:path';
import type { PostedVideo, QueuedProduct, VideoQueueItem } from '../../shared/types.js';
import { buildCaption, buildHashtags } from '../posting-package.js';

/**
 * Integration tests for the content-manager orchestration shell (`buildPostingPackage`
 * + `markAsPosted`). These were the last untested halves of the module: the pure text /
 * date / window decisions live in `posting-package.ts` / `posting-schedule.ts` /
 * `posting-window.ts` (each separately covered), but the fs-orchestration glue that
 * produces every operator-facing file and mutates the video/product/posted state had no
 * regression cover (TD5).
 *
 * The persistence layer (`state.js`, `config.js`) is this app's DB-equivalent, so it is
 * mocked at that boundary; `getProjectRoot` points at a real temp dir so the genuine
 * `fs` writes (video copy, caption.txt, product-link.txt, posting-notes.txt) actually
 * happen and are asserted on disk — mock at the I/O boundary, real fs for the side effect.
 */

const PROJECT_ROOT = '/tmp/tt-auto-content-manager-test';

const {
  mockLoadConfig,
  mockReadVideoQueue,
  mockWriteVideoQueue,
  mockReadProductQueue,
  mockWriteProductQueue,
  mockReadPosted,
  mockWritePosted,
} = vi.hoisted(() => ({
  mockLoadConfig: vi.fn(),
  mockReadVideoQueue: vi.fn(),
  mockWriteVideoQueue: vi.fn(),
  mockReadProductQueue: vi.fn(),
  mockWriteProductQueue: vi.fn(),
  mockReadPosted: vi.fn(),
  mockWritePosted: vi.fn(),
}));

vi.mock('../../shared/config.js', () => ({
  getProjectRoot: () => PROJECT_ROOT,
  loadConfig: mockLoadConfig,
}));

vi.mock('../../shared/state.js', () => ({
  readVideoQueue: mockReadVideoQueue,
  writeVideoQueue: mockWriteVideoQueue,
  readProductQueue: mockReadProductQueue,
  writeProductQueue: mockWriteProductQueue,
  readPosted: mockReadPosted,
  writePosted: mockWritePosted,
}));

import { buildPostingPackage, markAsPosted } from '../index.js';

function makeConfig(pilotProgramActive: boolean): unknown {
  return {
    channel: { maxVideosPerWeek: 5, pilotProgramActive },
    posting: { minHoursBetweenPosts: 4, optimalTimes: ['09:00', '18:00'] },
  };
}

function makeProduct(overrides: Partial<QueuedProduct> = {}): QueuedProduct {
  return {
    id: 'prod-1',
    productName: 'Magnesium Glycinate Complex',
    productUrl: 'https://shop.tiktok.com/p/magnesium',
    tiktokShopId: 'shop-123',
    category: 'supplements',
    commissionRate: 0.2,
    shopPerformanceScore: 97,
    score: 88,
    scoreBreakdown: {
      salesVelocity: 30,
      shopPerformance: 25,
      videoEngagement: 18,
      assetAvailability: 15,
    },
    researchedAt: '2026-06-25T00:00:00.000Z',
    status: 'video_ready',
    soldCount: 1000,
    price: '$19.99',
    rating: 4.7,
    reviewCount: 220,
    sellerName: 'HealthCo',
    imageUrl: 'https://img.example/x.jpg',
    ...overrides,
  };
}

function makeQueueItem(overrides: Partial<VideoQueueItem> = {}): VideoQueueItem {
  return {
    productId: 'shop-123',
    productName: 'Magnesium Glycinate Complex',
    videoPath: '/out/shop-123/video.mp4',
    caption: 'Magnesium Glycinate Complex\n\n#tiktokshop',
    hashtags: ['#tiktokshop'],
    productLink: 'https://shop.tiktok.com/p/magnesium',
    suggestedPostTime: '2026-06-26T09:00:00.000Z',
    status: 'post_ready',
    queuedAt: '2026-06-25T12:00:00.000Z',
    ...overrides,
  };
}

function makeRecentPosts(count: number): PostedVideo[] {
  const now = new Date().toISOString();
  return Array.from({ length: count }, (_, i) => ({
    productId: `posted-${i}`,
    productName: `Posted ${i}`,
    postedAt: now,
    tiktokVideoUrl: `https://tiktok.example/v/${i}`,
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
  }));
}

function writeSourceVideo(name = 'source-video.mp4', contents = 'fake-mp4-bytes'): string {
  const path = resolve(PROJECT_ROOT, name);
  writeFileSync(path, contents);
  return path;
}

function readyDirOf(product: QueuedProduct): string {
  return resolve(PROJECT_ROOT, 'output', 'ready', product.tiktokShopId);
}

beforeEach(() => {
  mkdirSync(PROJECT_ROOT, { recursive: true });
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  mockLoadConfig.mockReturnValue(makeConfig(true));
  mockReadVideoQueue.mockReturnValue([]);
  mockReadProductQueue.mockReturnValue([]);
  mockReadPosted.mockReturnValue([]);
});

afterEach(() => {
  rmSync(PROJECT_ROOT, { recursive: true, force: true });
  vi.clearAllMocks();
});

describe('buildPostingPackage — guard branches', () => {
  it('returns null when the weekly posting limit is reached', () => {
    mockReadPosted.mockReturnValue(makeRecentPosts(5));
    const result = buildPostingPackage(makeProduct(), writeSourceVideo());
    expect(result).toBeNull();
  });

  it('does not touch the video queue when the weekly limit is reached', () => {
    mockReadPosted.mockReturnValue(makeRecentPosts(5));
    buildPostingPackage(makeProduct(), writeSourceVideo());
    expect(mockWriteVideoQueue).not.toHaveBeenCalled();
  });

  it('returns null when the source video file does not exist', () => {
    const result = buildPostingPackage(makeProduct(), resolve(PROJECT_ROOT, 'missing.mp4'));
    expect(result).toBeNull();
  });

  it('returns null when the source video file is empty', () => {
    const empty = writeSourceVideo('empty.mp4', '');
    const result = buildPostingPackage(makeProduct(), empty);
    expect(result).toBeNull();
  });
});

describe('buildPostingPackage — packaging during the pilot phase', () => {
  it('copies the source video into the ready folder', () => {
    const product = makeProduct();
    buildPostingPackage(product, writeSourceVideo());
    expect(existsSync(resolve(readyDirOf(product), 'video.mp4'))).toBe(true);
  });

  it('writes caption.txt without an affiliate CTA during the pilot phase', () => {
    const product = makeProduct();
    buildPostingPackage(product, writeSourceVideo());
    const expected = buildCaption(product.productName, buildHashtags(product.category), false);
    expect(readFileSync(resolve(readyDirOf(product), 'caption.txt'), 'utf-8')).toBe(expected);
  });

  it('writes the product URL to product-link.txt', () => {
    const product = makeProduct();
    buildPostingPackage(product, writeSourceVideo());
    expect(readFileSync(resolve(readyDirOf(product), 'product-link.txt'), 'utf-8')).toBe(
      product.productUrl,
    );
  });

  it('writes posting-notes.txt with the pilot no-affiliate reminder', () => {
    const product = makeProduct();
    buildPostingPackage(product, writeSourceVideo());
    const notes = readFileSync(resolve(readyDirOf(product), 'posting-notes.txt'), 'utf-8');
    expect(notes).toContain('NO affiliate link (pilot phase — building subscribers)');
  });

  it('returns a post_ready VideoQueueItem keyed by the tiktok shop id', () => {
    const product = makeProduct();
    const item = buildPostingPackage(product, writeSourceVideo());
    expect(item).toMatchObject({
      productId: product.tiktokShopId,
      productName: product.productName,
      productLink: product.productUrl,
      hashtags: buildHashtags(product.category),
      status: 'post_ready',
    });
  });

  it('appends the new item to the video queue', () => {
    const product = makeProduct();
    const item = buildPostingPackage(product, writeSourceVideo());
    expect(mockWriteVideoQueue).toHaveBeenCalledWith([item]);
  });

  it('marks the source product as post_ready in the product queue', () => {
    const product = makeProduct();
    mockReadProductQueue.mockReturnValue([product]);
    buildPostingPackage(product, writeSourceVideo());
    const written = mockWriteProductQueue.mock.calls[0]?.[0] as QueuedProduct[];
    expect(written[0]?.status).toBe('post_ready');
  });

  it('leaves the product queue unwritten when the product is absent from it', () => {
    mockReadProductQueue.mockReturnValue([]);
    buildPostingPackage(makeProduct(), writeSourceVideo());
    expect(mockWriteProductQueue).not.toHaveBeenCalled();
  });
});

describe('buildPostingPackage — once the pilot phase ends', () => {
  it('writes caption.txt with the affiliate CTA', () => {
    mockLoadConfig.mockReturnValue(makeConfig(false));
    const product = makeProduct();
    buildPostingPackage(product, writeSourceVideo());
    const expected = buildCaption(product.productName, buildHashtags(product.category), true);
    expect(readFileSync(resolve(readyDirOf(product), 'caption.txt'), 'utf-8')).toBe(expected);
  });

  it('writes posting-notes.txt with the affiliate action item', () => {
    mockLoadConfig.mockReturnValue(makeConfig(false));
    const product = makeProduct();
    buildPostingPackage(product, writeSourceVideo());
    const notes = readFileSync(resolve(readyDirOf(product), 'posting-notes.txt'), 'utf-8');
    expect(notes).toContain('- [ ] Add TikTok Shop product link');
  });
});

describe('markAsPosted', () => {
  it('does nothing when the product is not in the video queue', () => {
    mockReadVideoQueue.mockReturnValue([]);
    markAsPosted('shop-123', 'https://tiktok.example/v/1');
    expect(mockWritePosted).not.toHaveBeenCalled();
  });

  it('appends a posted entry with zeroed performance metrics', () => {
    const item = makeQueueItem();
    mockReadVideoQueue.mockReturnValue([item]);
    markAsPosted(item.productId, 'https://tiktok.example/v/1');
    const written = mockWritePosted.mock.calls[0]?.[0] as PostedVideo[];
    expect(written[0]).toMatchObject({
      productId: item.productId,
      productName: item.productName,
      caption: item.caption,
      tiktokVideoUrl: 'https://tiktok.example/v/1',
      performance: {
        views: 0,
        likes: 0,
        comments: 0,
        shares: 0,
        clicks: 0,
        conversions: 0,
        commissionEarned: 0,
      },
    });
  });

  it('removes the posted item from the video queue', () => {
    const item = makeQueueItem();
    mockReadVideoQueue.mockReturnValue([item, makeQueueItem({ productId: 'shop-999' })]);
    markAsPosted(item.productId, 'https://tiktok.example/v/1');
    const written = mockWriteVideoQueue.mock.calls[0]?.[0] as VideoQueueItem[];
    expect(written.map((v) => v.productId)).toEqual(['shop-999']);
  });

  it('marks the product as posted in the product queue', () => {
    const item = makeQueueItem();
    mockReadVideoQueue.mockReturnValue([item]);
    mockReadProductQueue.mockReturnValue([makeProduct({ tiktokShopId: item.productId })]);
    markAsPosted(item.productId, 'https://tiktok.example/v/1');
    const written = mockWriteProductQueue.mock.calls[0]?.[0] as QueuedProduct[];
    expect(written[0]?.status).toBe('posted');
  });

  it('leaves the product queue unwritten when the product is absent from it', () => {
    const item = makeQueueItem();
    mockReadVideoQueue.mockReturnValue([item]);
    mockReadProductQueue.mockReturnValue([]);
    markAsPosted(item.productId, 'https://tiktok.example/v/1');
    expect(mockWriteProductQueue).not.toHaveBeenCalled();
  });
});
