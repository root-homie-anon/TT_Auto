import { copyFile, mkdir, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { Channel } from '../channels/schema.js';
import { AI_LABEL_REMINDER, runGate, type GateReport } from '../compliance/gate.js';
import type { Config } from '../config/load.js';
import type { Db } from '../db/db.js';
import { parseProbe, probeArgs } from '../ffmpeg/probe.js';
import { run } from '../proc/run.js';
import { growthConceptSchema, scriptSchema, type GrowthConcept, type Script } from './types.js';

// Stages 6 and 7: gate the assembled video, then write the folder the owner posts from. Nothing
// reaches out/ without a passing report.

const RECENT_VIDEOS = 20;

export interface PackageResult {
  report: GateReport;
  /** Null when the gate rejected the video. */
  dir: string | null;
}

export async function gateAndPackage(
  db: Db,
  config: Config,
  channels: readonly Channel[],
  videoId: string,
): Promise<PackageResult> {
  const video = await db.video.findUniqueOrThrow({
    where: { id: videoId },
    include: {
      account: true,
      assets: { where: { kind: 'render' }, orderBy: { createdAt: 'desc' } },
    },
  });
  if (video.status !== 'assembled') {
    throw new Error(`video ${videoId} is '${video.status}', not 'assembled'`);
  }
  const channel = channels.find((c) => c.slug === video.account.channelSlug);
  if (!channel) throw new Error(`no channel config for '${video.account.channelSlug}'`);
  const render = video.assets[0];
  if (!render) throw new Error(`video ${videoId} has no render`);
  const concept = growthConceptSchema.parse(video.concept);
  const script = scriptSchema.parse(video.script);

  const earlier = await db.video.findMany({
    where: {
      accountId: video.accountId,
      id: { not: videoId },
      mode: 'growth',
      status: { in: ['packaged', 'posted'] },
    },
    orderBy: { createdAt: 'desc' },
    take: RECENT_VIDEOS,
  });
  const postNote = postMd(channel, concept);
  const report = await runGate({
    channel,
    mode: channel.modes.find((m) => m === video.mode) ?? 'showcase',
    productId: video.productId,
    concept,
    script,
    recent: earlier.map((v) => ({
      id: v.id,
      concept: growthConceptSchema.parse(v.concept),
      script: scriptSchema.parse(v.script),
    })),
    postNote,
    frame: { width: config.render.width, height: config.render.height },
    probe: async () => parseProbe((await run(config.bin.ffprobe, probeArgs(render.path))).stdout),
  });

  const compliance = { pass: report.pass, checks: report.checks.map((c) => ({ ...c })) };
  if (!report.pass) {
    const failReason = report.checks
      .filter((c) => !c.pass)
      .map((c) => `${c.check}: ${c.evidence}`)
      .join('; ');
    await db.video.update({
      where: { id: videoId },
      data: { status: 'rejected', compliance, failReason },
    });
    return { report, dir: null };
  }

  const dir = path.join(
    config.paths.out,
    channel.slug,
    `${concept.format}-ep${String(concept.episode).padStart(3, '0')}-${videoId}`,
  );
  const meta = {
    videoId,
    channel: channel.slug,
    mode: video.mode,
    format: concept.format,
    episode: concept.episode,
    productId: video.productId,
  };
  await writePackage(dir, render.path, {
    'caption.txt': captionTxt(script),
    'post.md': postNote,
    'compliance.json': `${JSON.stringify(compliance, null, 2)}\n`,
    'meta.json': `${JSON.stringify(meta, null, 2)}\n`,
  });
  await db.video.update({
    where: { id: videoId },
    data: { status: 'packaged', compliance, packagePath: dir, failReason: null },
  });
  return { report, dir };
}

export function captionTxt(script: Script): string {
  return `${[script.caption, script.hashtags.join(' ')].filter(Boolean).join('\n\n')}\n`;
}

export function postMd(channel: Channel, concept: GrowthConcept): string {
  const account = channel.tiktokHandle ? `${channel.name} (${channel.tiktokHandle})` : channel.name;
  return [
    `# ${account}: ${concept.format}, episode ${concept.episode}`,
    '',
    `- [ ] ${AI_LABEL_REMINDER}`,
    '- [ ] Paste caption.txt as the caption.',
    '- [ ] Growth video: do not attach a product link.',
    '',
  ].join('\n');
}

/** Builds next to the final folder and renames, so out/ never shows a half-written package. */
async function writePackage(
  dir: string,
  videoFile: string,
  files: Record<string, string>,
): Promise<void> {
  const partial = `${dir}.partial`;
  await rm(partial, { recursive: true, force: true });
  await mkdir(partial, { recursive: true });
  await copyFile(videoFile, path.join(partial, 'video.mp4'));
  for (const [name, text] of Object.entries(files)) await writeFile(path.join(partial, name), text);
  await rm(dir, { recursive: true, force: true });
  await rename(partial, dir);
}
