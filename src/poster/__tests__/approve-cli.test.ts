import { describe, it, expect } from 'vitest';
import type { VideoQueueItem } from '../../shared/types.js';
import { resolveApprovalSelection, slugify, toApprovedVideo } from '../approve-cli.js';

function queueItem(productId: string, productName = `Product ${productId}`): VideoQueueItem {
  return {
    productId,
    productName,
    videoPath: `/out/${productId}.mp4`,
    caption: 'caption',
    hashtags: ['#health'],
    productLink: 'https://shop.example/p',
    suggestedPostTime: '2026-06-17T12:00:00.000Z',
    status: 'post_ready',
    queuedAt: '2026-06-17T09:00:00.000Z',
  };
}

describe('slugify', () => {
  it('lowercases and hyphenates spaces', () => {
    expect(slugify('Magnesium Glycinate')).toBe('magnesium-glycinate');
  });

  it('collapses runs of non-alphanumerics into a single hyphen', () => {
    expect(slugify('Vitamin   D3 + K2!!')).toBe('vitamin-d3-k2');
  });

  it('trims leading and trailing separators', () => {
    expect(slugify('  --Collagen Peptides--  ')).toBe('collagen-peptides');
  });

  it('is idempotent on an already-slugged value', () => {
    expect(slugify('ashwagandha-root')).toBe('ashwagandha-root');
  });
});

describe('toApprovedVideo', () => {
  it('maps productId to videoId and derives slug and title from productName', () => {
    expect(toApprovedVideo(queueItem('abc123', 'Magnesium Glycinate'))).toEqual({
      videoId: 'abc123',
      productSlug: 'magnesium-glycinate',
      title: 'Magnesium Glycinate',
    });
  });
});

describe('resolveApprovalSelection', () => {
  it('resolves all requested ids in request order', () => {
    const queue = [queueItem('a'), queueItem('b'), queueItem('c')];
    const result = resolveApprovalSelection(['c', 'a'], queue);
    expect(result.approvedVideos.map((v) => v.videoId)).toEqual(['c', 'a']);
    expect(result.unknownIds).toEqual([]);
    expect(result.duplicateIds).toEqual([]);
  });

  it('reports an unknown id and excludes it from approvedVideos', () => {
    const result = resolveApprovalSelection(['a', 'ghost'], [queueItem('a')]);
    expect(result.approvedVideos.map((v) => v.videoId)).toEqual(['a']);
    expect(result.unknownIds).toEqual(['ghost']);
  });

  it('dedupes a repeated id and reports it once as duplicate', () => {
    const result = resolveApprovalSelection(['a', 'a'], [queueItem('a')]);
    expect(result.approvedVideos.map((v) => v.videoId)).toEqual(['a']);
    expect(result.duplicateIds).toEqual(['a']);
  });

  it('partitions a mixed request into approved, unknown, and duplicate', () => {
    const queue = [queueItem('a'), queueItem('b')];
    const result = resolveApprovalSelection(['a', 'b', 'a', 'ghost'], queue);
    expect(result.approvedVideos.map((v) => v.videoId)).toEqual(['a', 'b']);
    expect(result.duplicateIds).toEqual(['a']);
    expect(result.unknownIds).toEqual(['ghost']);
  });

  it('returns empty result for an empty request', () => {
    const result = resolveApprovalSelection([], [queueItem('a')]);
    expect(result.approvedVideos).toEqual([]);
    expect(result.unknownIds).toEqual([]);
    expect(result.duplicateIds).toEqual([]);
  });

  it('treats every requested id as unknown when the queue is empty', () => {
    const result = resolveApprovalSelection(['a', 'b'], []);
    expect(result.approvedVideos).toEqual([]);
    expect(result.unknownIds).toEqual(['a', 'b']);
  });
})
