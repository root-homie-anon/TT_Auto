import { describe, it, expect } from 'vitest';
import type { VideoQueueItem } from '../../shared/types.js';
import { createPlatformPoster, PlatformPosterNotImplementedError } from '../platform-poster.js';

function fakeVideo(productId: string): VideoQueueItem {
  // Only productId is read by the seam; the rest satisfies the type.
  return { productId } as VideoQueueItem;
}

describe('createPlatformPoster', () => {
  it('returns an object exposing a post() method', () => {
    const poster = createPlatformPoster();
    expect(typeof poster.post).toBe('function');
  });

  it('throws PlatformPosterNotImplementedError when post() is called', () => {
    const poster = createPlatformPoster();
    expect(() => poster.post(fakeVideo('prod-1'))).toThrow(PlatformPosterNotImplementedError);
  });

  it('names the offending videoId in the error message', () => {
    const poster = createPlatformPoster();
    expect(() => poster.post(fakeVideo('prod-42'))).toThrow(/prod-42/);
  });

  it('surfaces a guidance message pointing at features.autoPost', () => {
    const poster = createPlatformPoster();
    expect(() => poster.post(fakeVideo('prod-1'))).toThrow(/features\.autoPost/);
  });
});

describe('PlatformPosterNotImplementedError', () => {
  it('is an Error subclass with a stable name', () => {
    const error = new PlatformPosterNotImplementedError('prod-1');
    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe('PlatformPosterNotImplementedError');
  });
});
