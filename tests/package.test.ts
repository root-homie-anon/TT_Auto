import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadChannels } from '../src/channels/load.js';
import { loadConfig, type Config } from '../src/config/load.js';
import { run } from '../src/proc/run.js';
import { gateAndPackage } from '../src/stages/package.js';
import type { Script } from '../src/stages/types.js';
import { cleanVideo } from './helpers/growth.js';
import { tempDb, type TempDb } from './helpers/temp-db.js';

describe('gate and package', () => {
  let tmp: TempDb;
  let dir: string;
  let config: Config;
  const channels = loadChannels(loadConfig());

  beforeEach(async () => {
    tmp = await tempDb();
    dir = mkdtempSync(path.join(tmpdir(), 'engine-package-'));
    config = { ...tmp.config, paths: { ...tmp.config.paths, out: path.join(dir, 'out') } };
  });
  afterEach(async () => {
    await tmp.cleanup();
    rmSync(dir, { recursive: true, force: true });
  });

  async function assembled(over: Partial<Script> = {}): Promise<string> {
    const file = path.join(dir, 'render.mp4');
    const source = 'color=c=navy:s=1080x1920:d=0.5:r=30';
    await run(config.bin.ffmpeg, [
      ...['-v', 'error', '-y', '-f', 'lavfi', '-i', source],
      ...['-f', 'lavfi', '-i', 'anullsrc=r=48000', '-shortest', '-preset', 'ultrafast', file],
    ]);
    const { concept, script } = cleanVideo();
    const video = await tmp.db.video.create({
      data: {
        account: { create: { channelSlug: 'survival', handle: '' } },
        mode: 'growth',
        format: concept.format,
        status: 'assembled',
        concept,
        script: { ...script, ...over },
        assets: {
          create: { kind: 'render', origin: 'generated', path: file, sha256: 'x', meta: {} },
        },
      },
    });
    return video.id;
  }

  it('writes the five hand-off files for a passing video', async () => {
    const { dir: out } = await gateAndPackage(tmp.db, config, channels, await assembled());
    expect(readdirSync(out ?? '').sort()).toEqual([
      'caption.txt',
      'compliance.json',
      'meta.json',
      'post.md',
      'video.mp4',
    ]);
  });

  it('puts the hashtags under the caption', async () => {
    const { dir: out } = await gateAndPackage(tmp.db, config, channels, await assembled());
    expect(readFileSync(path.join(out ?? '', 'caption.txt'), 'utf8')).toBe(
      'Episode one of the outage draw. Would yours get you through?\n\n#preparedness #poweroutage\n',
    );
  });

  it('writes nothing for a rejected video', async () => {
    const id = await assembled({ caption: 'Follow for part 2' });
    await gateAndPackage(tmp.db, config, channels, id);
    expect(existsSync(config.paths.out)).toBe(false);
  });

  it('records why a video was rejected', async () => {
    const id = await assembled({ caption: 'Follow for part 2' });
    await gateAndPackage(tmp.db, config, channels, id);
    expect(await tmp.db.video.findUnique({ where: { id } })).toMatchObject({
      status: 'rejected',
      failReason: 'engagement-bait: engagement bait: "follow for"',
    });
  });

  it('refuses a video that has not been assembled', async () => {
    const id = await assembled();
    await tmp.db.video.update({ where: { id }, data: { status: 'scripted' } });
    await expect(gateAndPackage(tmp.db, config, channels, id)).rejects.toThrow(/'scripted'/);
  });
});
