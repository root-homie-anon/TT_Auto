import type { Channel, ContentMode } from '../channels/schema.js';
import type { MediaInfo } from '../ffmpeg/probe.js';
import type { GrowthConcept, Script } from '../stages/types.js';
import {
  findBannedPhrases,
  findChanceGame,
  findEngagementBait,
  findFabricatedProof,
  normalize,
  scriptTexts,
} from './text.js';

// Stage 6. Fails closed: a check that throws, or a mode whose checks do not exist yet, is a reject.

export const AI_LABEL_REMINDER = 'Turn ON "AI-generated content" before posting.';

/** Share of words two scripts may have in common before the newer one counts as a near-duplicate. */
const MAX_SIMILARITY = 0.8;

export interface GateInput {
  channel: Channel;
  mode: ContentMode;
  productId: string | null;
  concept: GrowthConcept;
  script: Script;
  /** The channel's most recent other videos. */
  recent: readonly { id: string; concept: GrowthConcept; script: Script }[];
  /** The hand-off note exactly as it will be written. */
  postNote: string;
  frame: { width: number; height: number };
  probe: () => Promise<MediaInfo>;
}

export interface CheckResult {
  check: string;
  pass: boolean;
  evidence: string;
}

export interface GateReport {
  pass: boolean;
  checks: CheckResult[];
}

/** What the text-only checks need, so stage 3 can run them before any asset is paid for. */
export type ScriptGateInput = Pick<GateInput, 'channel' | 'concept' | 'script' | 'recent'>;

/** Returns the evidence for a pass; throws a Rejection (or anything else) to reject. */
type Check<T> = (input: T) => string | Promise<string>;

class Rejection extends Error {}

const SCRIPT_CHECKS: Record<string, Check<ScriptGateInput>> = {
  'engagement-bait': ({ script }) =>
    noneFound(findEngagementBait(scriptTexts(script)), 'engagement bait'),
  'chance-game': ({ script }) =>
    noneFound(findChanceGame(scriptTexts(script)), 'game-of-chance wording'),
  'fabricated-proof': ({ script }) =>
    noneFound(findFabricatedProof(scriptTexts(script)), 'invented proof'),
  'banned-phrases': ({ script, channel }) =>
    noneFound(
      findBannedPhrases(scriptTexts(script), channel.claims.bannedPhrases),
      'banned phrases',
    ),
  'real-outcome': ({ channel, concept, script }) => {
    const format = channel.growth.formats.find((f) => f.id === concept.format);
    if (!format) throw new Rejection(`unknown format ${concept.format}`);
    const strangers = concept.items.filter((i) => !format.items.includes(i));
    if (strangers.length > 0) {
      throw new Rejection(`items not in the channel config: ${strangers.join(', ')}`);
    }
    if (new Set(concept.items).size !== concept.items.length) {
      throw new Rejection('an item appears twice, so the odds are not what the viewer sees');
    }
    const shown = script.onScreen.map(normalize);
    const missing = concept.items.filter((i) => !shown.some((s) => s.includes(normalize(i))));
    if (missing.length > 0) throw new Rejection(`never shown on screen: ${missing.join(', ')}`);
    return `${concept.items.length} items, each shown on screen`;
  },
  'near-duplicate': ({ concept, script, recent }) => {
    let closest = 0;
    for (const other of recent) {
      if (JSON.stringify(other.concept.items) === JSON.stringify(concept.items)) {
        throw new Rejection(`same item order as video ${other.id}`);
      }
      const similarity = wordOverlap(
        freshWords(script, concept),
        freshWords(other.script, other.concept),
      );
      if (similarity > MAX_SIMILARITY) {
        throw new Rejection(`${Math.round(similarity * 100)}% the same words as video ${other.id}`);
      }
      closest = Math.max(closest, similarity);
    }
    return `closest of ${recent.length} recent videos shares ${Math.round(closest * 100)}% of its words`;
  },
};

const CHECKS: Record<string, Check<GateInput>> = {
  'mode-supported': ({ mode }) => {
    if (mode !== 'growth') {
      throw new Rejection(`${mode} needs product-pixel and claims checks that are not built yet`);
    }
    return 'growth video, no shoppable content';
  },
  'no-product': ({ productId }) => {
    if (productId) throw new Rejection(`growth video is linked to product ${productId}`);
    return 'no listing attached';
  },
  ...SCRIPT_CHECKS,
  'ai-label-reminder': ({ postNote }) => {
    if (!postNote.includes(AI_LABEL_REMINDER)) throw new Rejection('post.md lacks the reminder');
    return 'reminder is in post.md';
  },
  'video-file': async ({ probe, frame }) => {
    const { video, durationMs } = await probe();
    if (video.width !== frame.width || video.height !== frame.height) {
      throw new Rejection(
        `video is ${video.width}x${video.height}, expected ${frame.width}x${frame.height}`,
      );
    }
    return `${video.width}x${video.height}, ${(durationMs / 1000).toFixed(1)} s, has audio`;
  },
};

export const runGate = (input: GateInput): Promise<GateReport> => runChecks(CHECKS, input);

export const runScriptGate = (input: ScriptGateInput): Promise<GateReport> =>
  runChecks(SCRIPT_CHECKS, input);

async function runChecks<T>(all: Record<string, Check<T>>, input: T): Promise<GateReport> {
  const checks: CheckResult[] = [];
  for (const [check, run] of Object.entries(all)) {
    try {
      checks.push({ check, pass: true, evidence: await run(input) });
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      const evidence = e instanceof Rejection ? message : `check failed to run: ${message}`;
      checks.push({ check, pass: false, evidence });
    }
  }
  return { pass: checks.every((c) => c.pass), checks };
}

function noneFound(found: readonly string[], what: string): string {
  if (found.length > 0) throw new Rejection(`${what}: ${found.map((f) => `"${f}"`).join(', ')}`);
  return `no ${what} found`;
}

/** The prompt and items repeat by design within a series; only the rest has to be new each time. */
function freshWords(script: Script, concept: GrowthConcept): Set<string> {
  const words = (texts: readonly string[]): string[] =>
    texts.flatMap((t) => normalize(t).match(/[\p{L}\p{N}']+/gu) ?? []);
  const fixed = new Set(words([concept.prompt, ...concept.items]));
  return new Set(
    words([script.voiceover, ...script.onScreen, script.caption]).filter((w) => !fixed.has(w)),
  );
}

/** Jaccard overlap. Two scripts with no words of their own are identical, not unrelated. */
function wordOverlap(a: ReadonlySet<string>, b: ReadonlySet<string>): number {
  if (a.size === 0 && b.size === 0) return 1;
  const shared = [...a].filter((w) => b.has(w)).length;
  return shared / (a.size + b.size - shared);
}
