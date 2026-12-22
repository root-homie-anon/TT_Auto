import { z } from 'zod';
import type { Channel } from '../channels/schema.js';
import { runScriptGate } from '../compliance/gate.js';
import type { Config } from '../config/load.js';
import type { Db } from '../db/db.js';
import type { JobHandler } from '../queue/handlers.js';
import { enqueueInTx, PermanentJobError } from '../queue/queue.js';
import { nextGrowthConcept } from './concept.js';
import { growthConceptSchema, scriptSchema, type GrowthConcept, type Script } from './types.js';

// Stage 3, growth mode. The writer supplies the words around the draw; the prompt and the items are
// added here, so no draft can drop or invent one. The text checks run now, before assets cost money.

const EARLIER_SCRIPTS = 20;
/** The first draft and one rewrite. */
const MAX_DRAFTS = 2;
/** A video that never reached the viewer leaves its episode number free for the next one. */
const DEAD = ['rejected', 'failed'];

export const draftSchema = z.strictObject({
  voiceover: z.string().min(1),
  /** The last on-screen line. */
  closing: z.string().min(1),
  caption: z.string().min(1),
  hashtags: z.array(z.string().min(1)),
});
export type ScriptDraft = z.infer<typeof draftSchema>;

export interface ScriptBrief {
  channel: Channel;
  concept: GrowthConcept;
  /** Newest first. */
  earlier: readonly Script[];
  rejected?: { draft: ScriptDraft; problems: string[] };
}

export type ScriptWriter = (
  brief: ScriptBrief,
  call: { videoId: string; signal?: AbortSignal },
) => Promise<ScriptDraft>;

/** Creates the channel's next growth episode and queues its script. Returns the video id. */
export async function startGrowthVideo(
  db: Db,
  config: Config,
  channel: Channel,
  random: () => number = Math.random,
): Promise<string> {
  return db.$transaction(async (tx) => {
    const account = await tx.account.upsert({
      where: { channelSlug: channel.slug },
      create: { channelSlug: channel.slug, handle: channel.tiktokHandle },
      update: {},
    });
    const history = await tx.video.findMany({
      where: { accountId: account.id, mode: 'growth', status: { notIn: DEAD } },
      orderBy: { createdAt: 'asc' },
    });
    const concept = nextGrowthConcept(
      channel,
      history.map((v) => growthConceptSchema.parse(v.concept)),
      random,
    );
    const video = await tx.video.create({
      data: { accountId: account.id, mode: 'growth', format: concept.format, concept },
    });
    await enqueueInTx(
      tx,
      { kind: 'growth.script', lane: 'llm', videoId: video.id, payload: {} },
      { maxAttempts: config.queue.max_attempts },
    );
    return video.id;
  });
}

/** Leaves the video 'scripted', or 'rejected' with the reasons when the rewrite fails too. */
export async function writeScript(
  db: Db,
  channels: readonly Channel[],
  write: ScriptWriter,
  videoId: string,
  signal?: AbortSignal,
): Promise<void> {
  const video = await db.video.findUniqueOrThrow({
    where: { id: videoId },
    include: { account: true },
  });
  // A retried job may find its work already committed.
  if (video.status === 'scripted') return;
  if (video.status !== 'concept') {
    throw new PermanentJobError(`video ${videoId} is '${video.status}', not 'concept'`);
  }
  const channel = channels.find((c) => c.slug === video.account.channelSlug);
  if (!channel) {
    throw new PermanentJobError(`no channel config for '${video.account.channelSlug}'`);
  }
  const concept = growthConceptSchema.parse(video.concept);
  const recent = (
    await db.video.findMany({
      where: {
        accountId: video.accountId,
        id: { not: videoId },
        mode: 'growth',
        status: { notIn: [...DEAD, 'concept'] },
      },
      orderBy: { createdAt: 'desc' },
      take: EARLIER_SCRIPTS,
    })
  ).map((v) => ({
    id: v.id,
    concept: growthConceptSchema.parse(v.concept),
    script: scriptSchema.parse(v.script),
  }));

  let rejected: ScriptBrief['rejected'];
  for (let i = 0; i < MAX_DRAFTS; i++) {
    const brief: ScriptBrief = { channel, concept, earlier: recent.map((r) => r.script) };
    const draft = await write(rejected ? { ...brief, rejected } : brief, {
      videoId,
      ...(signal && { signal }),
    });
    const script = assembleScript(concept, draft);
    const report = await runScriptGate({ channel, concept, script, recent });
    if (report.pass) {
      await db.video.update({
        where: { id: videoId },
        data: { status: 'scripted', script, failReason: null },
      });
      return;
    }
    const problems = report.checks.filter((c) => !c.pass).map((c) => `${c.check}: ${c.evidence}`);
    rejected = { draft, problems };
  }
  await db.video.update({
    where: { id: videoId },
    data: { status: 'rejected', failReason: rejected?.problems.join('; ') ?? null },
  });
}

export function scriptHandler(channels: readonly Channel[], write: ScriptWriter): JobHandler {
  return async (job, ctx) => {
    if (!job.videoId) throw new PermanentJobError('growth.script needs a video');
    await writeScript(ctx.db, channels, write, job.videoId, ctx.signal);
  };
}

export function assembleScript(concept: GrowthConcept, draft: ScriptDraft): Script {
  const tags = draft.hashtags.map((h) => h.replace(/[^\p{L}\p{N}_]/gu, '')).filter(Boolean);
  return scriptSchema.parse({
    voiceover: draft.voiceover,
    onScreen: [concept.prompt, ...concept.items, draft.closing],
    caption: draft.caption,
    hashtags: [...new Set(tags)].map((t) => `#${t}`),
  });
}
