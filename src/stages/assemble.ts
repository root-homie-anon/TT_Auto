import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import type { Channel } from '../channels/schema.js';
import type { Config } from '../config/load.js';
import type { Db } from '../db/db.js';
import { buildAss, chunkWords } from '../ffmpeg/captions.js';
import { exportArgs, loudnessArgs, parseLoudness } from '../ffmpeg/export.js';
import { cardsAss, growthArgs, growthTimeline } from '../ffmpeg/growth.js';
import { run } from '../proc/run.js';
import type { JobHandler } from '../queue/handlers.js';
import { PermanentJobError } from '../queue/queue.js';
import { gateAndPackage } from './package.js';
import { growthConceptSchema, scriptSchema } from './types.js';

// Stage 5, growth mode: one picture per item plus the voiceover become the video the gate checks.
// It takes assets from whichever vendor stage 4 ends up using.

/** What stage 4 stores on a 'scene' asset: the item the picture shows. */
const sceneMetaSchema = z.looseObject({ item: z.string().min(1) });
/** What stage 4 stores on the 'voiceover' asset. Without word times the video has no captions. */
const voiceMetaSchema = z.looseObject({
  words: z
    .array(z.strictObject({ startMs: z.number(), endMs: z.number(), text: z.string().min(1) }))
    .optional(),
});

const FFMPEG_TIMEOUT_MS = 10 * 60_000;

/** Leaves the video 'assembled' with a 'render' asset. */
export async function assembleGrowth(
  db: Db,
  config: Config,
  videoId: string,
  signal?: AbortSignal,
): Promise<void> {
  const video = await db.video.findUniqueOrThrow({
    where: { id: videoId },
    include: { assets: { orderBy: { createdAt: 'desc' } } },
  });
  // A retried job may find its work already committed.
  if (video.status === 'assembled') return;
  if (video.status !== 'assets') {
    throw new PermanentJobError(`video ${videoId} is '${video.status}', not 'assets'`);
  }
  if (video.mode !== 'growth') {
    throw new PermanentJobError(`video ${videoId} is ${video.mode}, not growth`);
  }
  const concept = growthConceptSchema.parse(video.concept);
  const script = scriptSchema.parse(video.script);

  const pictures = new Map<string, string>();
  for (const a of video.assets.filter((x) => x.kind === 'scene')) {
    const { item } = sceneMetaSchema.parse(a.meta);
    if (!pictures.has(item)) pictures.set(item, a.path);
  }
  const missing = concept.items.filter((i) => !pictures.has(i));
  if (missing.length > 0) throw new PermanentJobError(`no picture for: ${missing.join(', ')}`);
  const scenes = concept.items.map((i) => pictures.get(i) as string);
  const voice = video.assets.find((a) => a.kind === 'voiceover');
  if (!voice) throw new PermanentJobError(`video ${videoId} has no voiceover`);
  const { words } = voiceMetaSchema.parse(voice.meta);

  const dir = path.join(config.paths.data, 'renders', videoId);
  await mkdir(dir, { recursive: true });
  const { fps, encode, captions } = config.render;
  const ffmpeg = (args: string[]): ReturnType<typeof run> =>
    run(config.bin.ffmpeg, args, {
      cwd: dir,
      timeoutMs: FFMPEG_TIMEOUT_MS,
      ...(signal && { signal }),
    });

  const timeline = growthTimeline(scenes.length, await audioMs(config, voice.path), fps);
  const text = {
    prompt: concept.prompt,
    items: concept.items,
    closing: script.onScreen.at(-1) as string,
  };
  await writeFile(path.join(dir, 'cards.ass'), cardsAss(text, timeline, fps, captions.font));
  const base = path.join(dir, 'base.mp4');
  await ffmpeg(growthArgs(scenes, voice.path, 'cards.ass', timeline, config.render, encode, base));

  let captionFile: string | null = null;
  if (words && words.length > 0) {
    captionFile = 'captions.ass';
    await writeFile(path.join(dir, captionFile), buildAss(chunkWords(words), captions));
  }
  const loudness = parseLoudness((await ffmpeg(loudnessArgs(base, encode))).stderr);
  const out = path.join(dir, 'render.mp4');
  await ffmpeg(exportArgs(base, out, loudness, encode, captionFile));

  const sha256 = createHash('sha256')
    .update(await readFile(out))
    .digest('hex');
  await db.$transaction([
    db.asset.create({
      data: {
        kind: 'render',
        origin: 'generated',
        path: out,
        sha256,
        videoId,
        meta: { loops: timeline.loops, durationMs: timeline.durationMs },
      },
    }),
    db.video.update({ where: { id: videoId }, data: { status: 'assembled', failReason: null } }),
  ]);
}

/** Assembles, then gates and packages: both are local, and a retry resumes after the assembly. */
export function assembleHandler(channels: readonly Channel[]): JobHandler {
  return async (job, ctx) => {
    if (!job.videoId) throw new PermanentJobError('growth.assemble needs a video');
    const { status } = await ctx.db.video.findUniqueOrThrow({ where: { id: job.videoId } });
    // The gate had already ruled when the last attempt died; parking the job would undo that.
    if (status === 'packaged' || status === 'rejected') return;
    await assembleGrowth(ctx.db, ctx.config, job.videoId, ctx.signal);
    await gateAndPackage(ctx.db, ctx.config, channels, job.videoId);
  };
}

async function audioMs(config: Config, file: string): Promise<number> {
  const args = ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file];
  const seconds = Number((await run(config.bin.ffprobe, args)).stdout.trim());
  if (!(seconds > 0)) throw new PermanentJobError(`cannot read the voiceover length: ${file}`);
  return Math.round(seconds * 1000);
}
