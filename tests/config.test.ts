import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadChannels } from '../src/channels/load.js';
import { loadConfig } from '../src/config/load.js';

describe('config.json', () => {
  it('loads and resolves paths to absolute', () => {
    expect(path.isAbsolute(loadConfig().paths.state)).toBe(true);
  });

  it('keeps bare executable names for PATH lookup', () => {
    expect(loadConfig().bin.ffmpeg).toBe('ffmpeg');
  });
});

describe('channels', () => {
  it('loads all four channels from the repo', () => {
    expect(loadChannels(loadConfig()).map((c) => c.slug)).toEqual([
      'clothing',
      'survival',
      'tech',
      'wellness',
    ]);
  });

  it('restricts wellness to label facts', () => {
    const wellness = loadChannels(loadConfig()).find((c) => c.slug === 'wellness');
    expect(wellness?.claims.labelFactsOnly).toBe(true);
  });

  it('rejects a channel whose slug does not match its file name', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'engine-channels-'));
    const survival = loadChannels(loadConfig()).find((c) => c.slug === 'survival');
    writeFileSync(path.join(dir, 'other.json'), JSON.stringify(survival));
    expect(() => loadChannels(loadConfig(), dir)).toThrow(/does not match the file name/);
  });

  it('lists every invalid field in the error', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'engine-channels-'));
    writeFileSync(path.join(dir, 'bad.json'), JSON.stringify({ slug: 'bad' }));
    expect(() => loadChannels(loadConfig(), dir)).toThrow(/name:.*\n.*niche:/s);
  });
});
