import { describe, expect, it } from 'vitest';
import { AI_LABEL_REMINDER, runGate, type GateInput } from '../src/compliance/gate.js';
import {
  findBannedPhrases,
  findChanceGame,
  findEngagementBait,
  findFabricatedProof,
  normalize,
} from '../src/compliance/text.js';
import type { MediaInfo } from '../src/ffmpeg/probe.js';
import { nextGrowthConcept } from '../src/stages/concept.js';
import { channel, cleanVideo, seeded } from './helpers/growth.js';

const media = (width: number, height: number): MediaInfo => ({
  format: 'mp4',
  video: { index: 0, codec: 'h264', width, height, fps: 30, startS: 0 },
  audio: { index: 1, codec: 'aac', sampleRate: 48000, channels: 2, startS: 0 },
  durationMs: 9000,
  audioDelayMs: 0,
});

const input = (over: Partial<GateInput> = {}): GateInput => ({
  channel: channel('survival'),
  mode: 'growth',
  productId: null,
  ...cleanVideo(),
  recent: [],
  postNote: `- [ ] ${AI_LABEL_REMINDER}`,
  frame: { width: 1080, height: 1920 },
  probe: async () => media(1080, 1920),
  ...over,
});
const failures = async (over: Partial<GateInput>): Promise<string[]> =>
  (await runGate(input(over))).checks.filter((c) => !c.pass).map((c) => c.check);

describe('compliance gate', () => {
  it('passes a clean growth video', async () => {
    expect(await failures({})).toEqual([]);
  });

  it('rejects showcase videos until their checks exist', async () => {
    expect(await failures({ mode: 'showcase' })).toEqual(['mode-supported']);
  });

  it('rejects a growth video linked to a product', async () => {
    expect(await failures({ productId: 'p1' })).toEqual(['no-product']);
  });

  it('rejects when a check cannot run', async () => {
    const probe = async (): Promise<MediaInfo> => Promise.reject(new Error('ffprobe missing'));
    const report = await runGate(input({ probe }));
    expect(report.checks.find((c) => c.check === 'video-file')).toEqual({
      check: 'video-file',
      pass: false,
      evidence: 'check failed to run: ffprobe missing',
    });
  });

  it('rejects a landscape file', async () => {
    expect(await failures({ probe: async () => media(1920, 1080) })).toEqual(['video-file']);
  });

  it('rejects an item the viewer could never land on', async () => {
    const { concept, script } = cleanVideo();
    const onScreen = script.onScreen.filter((t) => t !== concept.items[3]);
    expect(await failures({ script: { ...script, onScreen } })).toEqual(['real-outcome']);
  });

  it('rejects an item missing from the channel config', async () => {
    const { concept, script } = cleanVideo();
    expect(
      await failures({
        concept: { ...concept, items: [...concept.items, 'gold bar'] },
        script: { ...script, onScreen: [...script.onScreen, 'gold bar'] },
      }),
    ).toEqual(['real-outcome']);
  });

  it('rejects the same script over a new item order', async () => {
    const { concept, script } = cleanVideo();
    const next = nextGrowthConcept(channel('survival'), [concept], seeded(9));
    expect(await failures({ concept: next, recent: [{ id: 'v1', concept, script }] })).toEqual([
      'near-duplicate',
    ]);
  });

  it('rejects a hand-off note without the AI label reminder', async () => {
    expect(await failures({ postNote: 'post it' })).toEqual(['ai-label-reminder']);
  });

  it('rejects a caption that calls the video a lottery', async () => {
    const { script } = cleanVideo();
    expect(await failures({ script: { ...script, caption: 'The outage lottery' } })).toEqual([
      'chance-game',
    ]);
  });

  it('reads hashtags as text', async () => {
    const { script } = cleanVideo();
    expect(await failures({ script: { ...script, hashtags: ['#follow_for_follow'] } })).toEqual([
      'engagement-bait',
    ]);
  });
});

describe('phrase rules', () => {
  it.each(['Welcome to the gear lottery', 'Lucky draw time', 'Spin the wheel', 'place your bets'])(
    'flags game-of-chance wording: %s',
    (text) => {
      expect(findChanceGame([normalize(text)])).not.toEqual([]);
    },
  );

  it.each(['Draw water from a creek', 'The fan spins quietly', 'You got lucky with that one'])(
    'allows ordinary words near chance terms: %s',
    (text) => {
      expect(findChanceGame([normalize(text)])).toEqual([]);
    },
  );

  it.each([
    'Follow for part 2',
    'follow me',
    'Go on, follow!',
    'Like if you agree',
    'Comment RADIO to get the list',
    'Tag a friend',
    'double-tap now',
    'f\u200bollow us',
    'Giveaway today',
  ])('flags engagement bait: %s', (text) => {
    expect(findEngagementBait([normalize(text)])).not.toEqual([]);
  });

  it.each([
    'What did you land on? Tell me in the comments.',
    'Follow the instructions on the filter',
    'A windproof lighter, for windy nights',
    'Looks like a headlamp',
  ])('allows ordinary text: %s', (text) => {
    expect(findEngagementBait([normalize(text)])).toEqual([]);
  });

  it.each(['I’ve tried them all', 'Doctors recommend it', 'clinically proven', 'before & after'])(
    'flags invented proof: %s',
    (text) => {
      expect(findFabricatedProof([normalize(text)])).not.toEqual([]);
    },
  );

  const banned = channel('wellness').claims.bannedPhrases;
  it.each(['Treatment for colds', 'curing', 'It heals', 'burns fat', 'weight-loss', 'glp 1'])(
    'flags banned health claims in any form: %s',
    (text) => {
      expect(findBannedPhrases([normalize(text)], banned)).not.toEqual([]);
    },
  );

  it('does not read "heal" inside "healthy" or "treat" inside "retreat"', () => {
    expect(findBannedPhrases(['a healthy retreat'], banned)).toEqual([]);
  });
});
