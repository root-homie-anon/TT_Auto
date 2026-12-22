import type { Channel } from '../channels/schema.js';
import type { GrowthConcept } from './types.js';

// Stage 2, growth mode. Picks the least-used format and an item order no recent episode has used.

export class ConceptError extends Error {
  override name = 'ConceptError';
}

const MAX_SHUFFLES = 50;

/** `history` is the channel's earlier growth concepts, oldest first. */
export function nextGrowthConcept(
  channel: Channel,
  history: readonly GrowthConcept[],
  random: () => number = Math.random,
): GrowthConcept {
  const formats = channel.growth.formats;
  if (!channel.modes.includes('growth') || formats.length === 0) {
    throw new ConceptError(`${channel.slug} has no growth formats`);
  }
  const uses = (id: string): number => history.filter((h) => h.format === id).length;
  const format = formats.reduce((best, f) => (uses(f.id) < uses(best.id) ? f : best));

  const earlier = history.filter((h) => h.format === format.id);
  const usedOrders = new Set(earlier.map((h) => orderKey(h.items)));
  // The first item is the video's opening frame, so two episodes in a row must not share it.
  const lastOpener = earlier.at(-1)?.items[0];
  for (let i = 0; i < MAX_SHUFFLES; i++) {
    const items = shuffle(format.items, random);
    if (items[0] === lastOpener || usedOrders.has(orderKey(items))) continue;
    return {
      mode: 'growth',
      format: format.id,
      episode: Math.max(0, ...earlier.map((h) => h.episode)) + 1,
      prompt: format.prompt,
      items,
    };
  }
  throw new ConceptError(`${channel.slug}/${format.id}: no unused item order found; add items`);
}

const orderKey = (items: readonly string[]): string => JSON.stringify(items);

function shuffle(items: readonly string[], random: () => number): string[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j] as string, out[i] as string];
  }
  return out;
}
