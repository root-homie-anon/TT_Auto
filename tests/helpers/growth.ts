import type { Channel } from '../../src/channels/schema.js';
import { loadChannels } from '../../src/channels/load.js';
import { loadConfig } from '../../src/config/load.js';
import { nextGrowthConcept } from '../../src/stages/concept.js';
import type { GrowthConcept, Script } from '../../src/stages/types.js';

export function channel(slug: string): Channel {
  const found = loadChannels(loadConfig()).find((c) => c.slug === slug);
  if (!found) throw new Error(`no channel ${slug}`);
  return found;
}

/** A repeatable stand-in for Math.random. */
export function seeded(seed: number): () => number {
  let s = seed;
  return () => {
    s = (s * 1664525 + 1013904223) % 2 ** 32;
    return s / 2 ** 32;
  };
}

export function cleanVideo(slug = 'survival'): { concept: GrowthConcept; script: Script } {
  const concept = nextGrowthConcept(channel(slug), [], seeded(1));
  return {
    concept,
    script: {
      voiceover: 'Grid down, three days, one item. Which one landed for you?',
      onScreen: [concept.prompt, ...concept.items, 'What did you land on?'],
      caption: 'Episode one of the outage draw. Would yours get you through?',
      hashtags: ['#preparedness', '#poweroutage'],
    },
  };
}
