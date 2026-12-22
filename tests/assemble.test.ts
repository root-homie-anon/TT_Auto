import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadChannels } from '../src/channels/load.js';
import { loadConfig, type Config } from '../src/config/load.js';
import { cardsAss, growthTimeline, ITEM_HOLD_MS } from '../src/ffmpeg/growth.js';
import { parseProbe, probeArgs } from '../src/ffmpeg/probe.js';
import { run } from '../src/proc/run.js';
import type { ClaimedJob } from '../src/shared/types.js';
import { assembleGrowth, assembleHandler } from '../src/stages/assemble.js';
import { cleanVideo } from './helpers/growth.js';
import { tempDb, type TempDb } from './helpers/temp-db.js';

describe('growth timeline', () => {
  it('plays whole loops, so every item is on screen equally long', () => {
    const { durationMs, holdFrames } = growthTimeline(8, 7340, 30);
    expect((durationMs * 30) / 1000 / holdFrames / 8).toBe(7);
  });

  it('leaves time for the closing question after the voice', () => {
    const t = growthTimeline(8, 7340, 30);
    expect(t.durationMs - t.closingAtMs).toBeGreaterThanOrEqual(2500);
  });

  it('changes the picture slowly enough to stay under three flashes a second', () => {
    expect(1000 / ITEM_HOLD_MS / 2).toBeLessThan(3);
  });
});

describe('cards', () => {
  const t = growthTimeline(2, 100, 30);
  const text = { prompt: 'Pause {now}', items: ['radio', 'stove'], closing: 'Keep it?' };
  const events = cardsAss(text, t, 30, 'Arial')
    .split('\n')
    .filter((l) => l.startsWith('Dialogue'));

  it('names the item that is on screen', () => {
    expect(events.filter((e) => e.includes(',Item,')).slice(0, 3)).toEqual([
      'Dialogue: 0,0:00:00.00,0:00:00.20,Item,,0,0,0,,radio',
      'Dialogue: 0,0:00:00.20,0:00:00.40,Item,,0,0,0,,stove',
      'Dialogue: 0,0:00:00.40,0:00:00.60,Item,,0,0,0,,radio',
    ]);
  });

  it('strips characters that would be read as styling codes', () => {
    expect(events[0]?.endsWith(',,Pause now')).toBe(true);
  });
});

describe('assembly', () => {
  const COLORS = ['red', 'lime', 'blue', 'yellow', 'magenta', 'cyan', 'white', 'gray'];
  const channels = loadChannels(loadConfig());
  let tmp: TempDb;
  let dir: string;
  let config: Config;

  beforeEach(async () => {
    tmp = await tempDb();
    dir = mkdtempSync(path.join(tmpdir(), 'engine-assemble-'));
    const { render, paths } = tmp.config;
    config = {
      ...tmp.config,
      paths: { ...paths, data: path.join(dir, 'data'), out: path.join(dir, 'out') },
      render: {
        ...render,
        width: 270,
        height: 480,
        encode: { ...render.encode, codec: 'libx264', preset: 'ultrafast' },
      },
    };
  });
  afterEach(async () => {
    await tmp.cleanup();
    rmSync(dir, { recursive: true, force: true });
  });

  async function withAssets(skipItem?: string): Promise<string> {
    const { concept, script } = cleanVideo();
    const voice = path.join(dir, 'voice.wav');
    const pictures = concept.items.map((_, i) => path.join(dir, `scene-${i}.png`));
    await run(config.bin.ffmpeg, [
      ...['-v', 'error', '-y'],
      ...COLORS.flatMap((c) => ['-f', 'lavfi', '-i', `color=c=${c}:s=300x300:d=1`]),
      ...['-f', 'lavfi', '-i', 'sine=frequency=440:duration=1'],
      ...pictures.flatMap((p, i) => ['-map', `${i}:v`, '-frames:v', '1', p]),
      ...['-map', `${COLORS.length}:a`, voice],
    ]);
    const scenes = concept.items
      .map((item, i) => ({ item, file: pictures[i] as string }))
      .filter((s) => s.item !== skipItem)
      .map((s) => ({
        kind: 'scene',
        origin: 'generated',
        path: s.file,
        sha256: 'x',
        meta: { item: s.item },
      }));
    const words = [{ startMs: 0, endMs: 900, text: 'Ready?' }];
    const video = await tmp.db.video.create({
      data: {
        account: { create: { channelSlug: 'survival', handle: '' } },
        mode: 'growth',
        format: concept.format,
        status: 'assets',
        concept,
        script,
        assets: {
          create: [
            ...scenes,
            { kind: 'voiceover', origin: 'generated', path: voice, sha256: 'x', meta: { words } },
          ],
        },
      },
    });
    return video.id;
  }

  const job = (videoId: string): ClaimedJob => ({
    id: 1,
    kind: 'growth.assemble',
    lane: 'cpu',
    videoId,
    payload: {},
    attempts: 1,
    maxAttempts: 3,
  });
  const handle = (videoId: string): Promise<void> =>
    assembleHandler(channels)(job(videoId), {
      db: tmp.db,
      config,
      signal: new AbortController().signal,
      progress: () => {},
    });

  /** Average colour near the bottom edge, below all text, in the middle of the given flash. */
  async function colorAt(file: string, flash: number): Promise<number[]> {
    const out = path.join(dir, `px-${flash}.rgb`);
    const at = ((flash + 0.5) * ITEM_HOLD_MS) / 1000;
    await run(config.bin.ffmpeg, [
      ...['-v', 'error', '-y', '-ss', String(at), '-i', file, '-frames:v', '1'],
      ...['-vf', 'crop=100:20:80:455,scale=1:1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', out],
    ]);
    return [...readFileSync(out)].map((v) => (v > 127 ? 1 : 0));
  }

  it('shows each item with its own picture and repeats the order', async () => {
    const id = await withAssets();
    await assembleGrowth(tmp.db, config, id);
    const render = await tmp.db.asset.findFirstOrThrow({ where: { videoId: id, kind: 'render' } });
    const seen = await Promise.all([0, 1, 2, 9].map((f) => colorAt(render.path, f)));
    expect(seen).toEqual([
      [1, 0, 0],
      [0, 1, 0],
      [0, 0, 1],
      [0, 1, 0],
    ]);
  });

  it('runs as long as the timeline says', async () => {
    const id = await withAssets();
    await assembleGrowth(tmp.db, config, id);
    const render = await tmp.db.asset.findFirstOrThrow({ where: { videoId: id, kind: 'render' } });
    const info = parseProbe((await run(config.bin.ffprobe, probeArgs(render.path))).stdout);
    expect(info.durationMs).toBe(growthTimeline(8, 1000, 30).durationMs);
  });

  it('hands a finished video to the gate and packages it', async () => {
    const id = await withAssets();
    await handle(id);
    const video = await tmp.db.video.findUniqueOrThrow({ where: { id } });
    expect([video.status, existsSync(path.join(video.packagePath ?? '', 'video.mp4'))]).toEqual([
      'packaged',
      true,
    ]);
  });

  it('leaves a packaged video alone when the job runs again', async () => {
    const id = await withAssets();
    await tmp.db.video.update({ where: { id }, data: { status: 'packaged' } });
    await expect(handle(id)).resolves.toBeUndefined();
  });

  it('refuses a video with a missing picture and names the item', async () => {
    const item = cleanVideo().concept.items[2] as string;
    await expect(assembleGrowth(tmp.db, config, await withAssets(item))).rejects.toThrow(
      `no picture for: ${item}`,
    );
  });

  it('refuses a video whose assets are not ready', async () => {
    const id = await withAssets();
    await tmp.db.video.update({ where: { id }, data: { status: 'scripted' } });
    await expect(assembleGrowth(tmp.db, config, id)).rejects.toThrow("'scripted', not 'assets'");
  });
});
