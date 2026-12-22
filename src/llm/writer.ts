import type Anthropic from '@anthropic-ai/sdk';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';
import type { Config } from '../config/load.js';
import type { Db } from '../db/db.js';
import { draftSchema, type ScriptBrief, type ScriptWriter } from '../stages/script.js';
import { recordCall } from './cost.js';

// The live writer behind stage 3. Tests use a stand-in, so nothing here runs without a key.

const MAX_TOKENS = 16_000;

const SYSTEM = `You write the words for short vertical videos on a TikTok channel. Each video is a "pause-lottery": items flash past, the viewer pauses, and whatever is on screen is theirs. The on-screen prompt and the items are already fixed and are added for you. You write everything else.

What makes a good one:
- The voiceover is 12 to 30 words, sounds like a person talking, and makes the situation feel real enough that the result matters. It does not list the items, because the viewer is meant to be surprised.
- The closing line is a specific question about the item they landed on, one that somebody who knows the niche would enjoy arguing about. At most 8 words.
- The caption is one or two short sentences and adds something the video does not say.
- 3 to 5 hashtags that people interested in the niche actually browse. No generic reach tags such as fyp or viral.
- It reads differently from the earlier episodes you are shown: a new angle, not new wording for the same one.

Hard limits. TikTok penalises the account for these:
- Never ask for a follow, like, share, save, tag or repost, and never offer anything in return for engagement. Asking a real question is fine.
- Never mention a prize, a giveaway or winning.
- Never frame it as gambling or a game of chance: no lottery, roulette, raffle, jackpot, lucky draw or spinning a wheel.
- Never claim personal experience, testing, expert approval or results. There is no person behind the voice.
- Name no brand, price, specification or performance figure, except one already in the on-screen prompt.
- Make no safety or medical promise about any item.`;

export function briefText(brief: ScriptBrief): string {
  const { channel, concept, earlier, rejected } = brief;
  const parts = [
    `Channel: ${channel.name} (${channel.niche})`,
    `Series: ${concept.format}, episode ${concept.episode}`,
    `On-screen prompt: ${concept.prompt}`,
    `Items, in order: ${concept.items.join(', ')}`,
  ];
  if (channel.claims.bannedPhrases.length > 0) {
    parts.push(`Words this channel may not use: ${channel.claims.bannedPhrases.join(', ')}`);
  }
  if (earlier.length > 0) {
    const lines = earlier.map((s) => `- ${s.voiceover} / ${s.onScreen.at(-1)} / ${s.caption}`);
    parts.push(`Earlier episodes (voiceover / closing line / caption):\n${lines.join('\n')}`);
  }
  if (rejected) {
    parts.push(
      `Your previous draft was rejected.\nDraft: ${JSON.stringify(rejected.draft)}\nProblems:\n${rejected.problems.map((p) => `- ${p}`).join('\n')}\nWrite a new version without these problems.`,
    );
  }
  return parts.join('\n\n');
}

export function claudeWriter(
  db: Db,
  config: Config,
  client: Pick<Anthropic, 'messages'>,
): ScriptWriter {
  return async (brief, { videoId, signal }) => {
    const ids = { stage: 'script', videoId };
    let response: Anthropic.Message;
    try {
      response = await client.messages.create(
        {
          model: config.llm.model,
          max_tokens: MAX_TOKENS,
          system: SYSTEM,
          messages: [{ role: 'user', content: briefText(brief) }],
          output_config: { effort: 'medium', format: zodOutputFormat(draftSchema) },
        },
        { signal },
      );
    } catch (e) {
      await recordCall(db, config, ids, null, false, e instanceof Error ? e.message : String(e));
      throw e;
    }
    try {
      // Any other stop reason (refusal, cut off, schema not met) leaves text that must not be used.
      if (response.stop_reason !== 'end_turn') {
        throw new Error(`no usable script: ${response.stop_reason}`);
      }
      const text = response.content.map((b) => (b.type === 'text' ? b.text : '')).join('');
      const draft = draftSchema.parse(JSON.parse(text));
      await recordCall(db, config, ids, response.usage, true);
      return draft;
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      await recordCall(db, config, ids, response.usage, false, message);
      throw e;
    }
  };
}
