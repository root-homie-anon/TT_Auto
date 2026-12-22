import type Anthropic from '@anthropic-ai/sdk';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadChannels } from '../src/channels/load.js';
import { loadConfig } from '../src/config/load.js';
import { claudeWriter } from '../src/llm/writer.js';
import {
  assembleScript,
  startGrowthVideo,
  writeScript,
  type ScriptBrief,
  type ScriptDraft,
  type ScriptWriter,
} from '../src/stages/script.js';
import { channel, cleanVideo, seeded } from './helpers/growth.js';
import { tempDb, type TempDb } from './helpers/temp-db.js';

const channels = loadChannels(loadConfig());
const clean: ScriptDraft = {
  voiceover: 'Grid down, three days, one item. Which one landed for you?',
  closing: 'Could you make it work?',
  caption: 'Episode one of the outage draw.',
  hashtags: ['preparedness', '#power outage'],
};
const bait: ScriptDraft = { ...clean, caption: 'Follow for part two.' };

let t: TempDb;
beforeEach(async () => {
  t = await tempDb();
});
afterEach(async () => {
  await t.cleanup();
});

/** Hands out the drafts in order and keeps the briefs it was given. */
function scripted(...drafts: ScriptDraft[]): { write: ScriptWriter; briefs: ScriptBrief[] } {
  const briefs: ScriptBrief[] = [];
  const write: ScriptWriter = async (brief) => {
    const draft = drafts[briefs.length];
    briefs.push(brief);
    if (!draft) throw new Error('asked for more drafts than expected');
    return draft;
  };
  return { write, briefs };
}

const start = (seed = 1): Promise<string> =>
  startGrowthVideo(t.db, t.config, channel('survival'), seeded(seed));
const video = (id: string) => t.db.video.findUniqueOrThrow({ where: { id } });

describe('growth script stage', () => {
  it('shows the prompt, every item in order, then the closing line', () => {
    const { concept } = cleanVideo();
    expect(assembleScript(concept, clean).onScreen).toEqual([
      concept.prompt,
      ...concept.items,
      clean.closing,
    ]);
  });

  it('turns loose tags into valid hashtags', () => {
    expect(assembleScript(cleanVideo().concept, clean).hashtags).toEqual([
      '#preparedness',
      '#poweroutage',
    ]);
  });

  it('queues a script job for the new video', async () => {
    const id = await start();
    expect(await t.db.job.findMany({ select: { kind: true, lane: true, videoId: true } })).toEqual([
      { kind: 'growth.script', lane: 'llm', videoId: id },
    ]);
  });

  it('numbers the next episode after the last one', async () => {
    await start(1);
    expect((await video(await start(2))).concept).toMatchObject({ episode: 2 });
  });

  it('gives a rejected video’s episode number to the next one', async () => {
    const first = await start(1);
    await t.db.video.update({ where: { id: first }, data: { status: 'rejected' } });
    expect((await video(await start(2))).concept).toMatchObject({ episode: 1 });
  });

  it('stores a clean first draft', async () => {
    const id = await start();
    await writeScript(t.db, channels, scripted(clean).write, id);
    expect(await video(id)).toMatchObject({
      status: 'scripted',
      script: { caption: clean.caption },
    });
  });

  it('sends the gate’s findings back with the rejected draft', async () => {
    const { write, briefs } = scripted(bait, clean);
    await writeScript(t.db, channels, write, await start());
    expect(briefs[1]?.rejected).toEqual({
      draft: bait,
      problems: ['engagement-bait: engagement bait: "follow for"'],
    });
  });

  it('keeps the rewrite when it passes', async () => {
    const id = await start();
    await writeScript(t.db, channels, scripted(bait, clean).write, id);
    expect((await video(id)).status).toBe('scripted');
  });

  it('rejects the video after one failed rewrite', async () => {
    const id = await start();
    await writeScript(t.db, channels, scripted(bait, bait, clean).write, id);
    expect(await video(id)).toMatchObject({
      status: 'rejected',
      script: null,
      failReason: 'engagement-bait: engagement bait: "follow for"',
    });
  });

  it('rejects a script that repeats an unposted earlier episode', async () => {
    await writeScript(t.db, channels, scripted(clean).write, await start(1));
    const second = await start(2);
    await writeScript(t.db, channels, scripted(clean, clean).write, second);
    expect((await video(second)).failReason).toMatch(/^near-duplicate: 100% the same words/);
  });

  it('does not write again when the job is retried after success', async () => {
    const id = await start();
    await writeScript(t.db, channels, scripted(clean).write, id);
    await expect(writeScript(t.db, channels, scripted().write, id)).resolves.toBeUndefined();
  });
});

describe('claude writer', () => {
  const reply = (over: Partial<Anthropic.Message>): Pick<Anthropic, 'messages'> =>
    ({
      messages: {
        create: async () => ({
          stop_reason: 'end_turn',
          content: [{ type: 'text', text: JSON.stringify(clean) }],
          usage: { input_tokens: 1_000_000, output_tokens: 100_000 },
          ...over,
        }),
      },
    }) as unknown as Pick<Anthropic, 'messages'>;
  const brief = (): ScriptBrief => ({
    channel: channel('survival'),
    concept: cleanVideo().concept,
    earlier: [],
  });

  it('returns the draft', async () => {
    const write = claudeWriter(t.db, t.config, reply({}));
    expect(await write(brief(), { videoId: 'v1' })).toEqual(clean);
  });

  it('logs what the call cost', async () => {
    await claudeWriter(t.db, t.config, reply({}))(brief(), { videoId: 'v1' });
    expect(await t.db.llmCall.findFirst()).toMatchObject({
      stage: 'script',
      videoId: 'v1',
      ok: true,
      costUsd: 3,
    });
  });

  it('refuses text from a call that did not finish normally', async () => {
    const write = claudeWriter(t.db, t.config, reply({ stop_reason: 'refusal' }));
    await expect(write(brief(), { videoId: 'v1' })).rejects.toThrow('no usable script: refusal');
  });

  it('still logs the cost of an unusable reply', async () => {
    const write = claudeWriter(t.db, t.config, reply({ stop_reason: 'max_tokens' }));
    await write(brief(), { videoId: 'v1' }).catch(() => {});
    expect(await t.db.llmCall.findFirst()).toMatchObject({ ok: false, costUsd: 3 });
  });
});
