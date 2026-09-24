import type { ProductCategory, VideoFormat } from '../shared/types.js';

interface FormatConfig {
  format: VideoFormat;
  durationTarget: number;
}

const FORMAT_MAP: Record<ProductCategory, FormatConfig> = {
  'supplements': { format: 'voiceover', durationTarget: 20 },
  'fitness-tools': { format: 'demo', durationTarget: 30 },
  'recovery': { format: 'demo', durationTarget: 30 },
  'sleep-wellness': { format: 'hook-text', durationTarget: 20 },
  'weight-management': { format: 'voiceover-before-after', durationTarget: 25 },
  'general-health': { format: 'voiceover', durationTarget: 20 },
};

/**
 * Resolves the video format and duration for a product category.
 *
 * `category` arrives from `product-queue.json` via `readProductQueue`, which is
 * a `JSON.parse(...) as QueuedProduct[]` with no validation — so at runtime it is
 * whatever string is on disk, not necessarily a `ProductCategory`. A bare
 * `FORMAT_MAP[category]` had two failure modes, both reached by a probe before
 * this guard existed:
 *
 *   - an unknown or misspelled category ('Supplements', 'skincare', '') returned
 *     `undefined`, and the caller's `const { format } = selectFormat(...)` threw
 *     `TypeError: Cannot destructure property 'format'` — naming neither the
 *     product nor the category that caused it;
 *   - a category named after an `Object.prototype` member ('constructor',
 *     'toString', 'valueOf', '__proto__') did NOT throw. It returned a
 *     prototype value, destructured to `format: undefined,
 *     durationTarget: undefined`, and the scriptwriter went on to build a prompt
 *     reading "## Video Format: undefined" / "Target duration: undefined
 *     seconds" / "undefined" for the format instructions, send it, and save a
 *     script with `format: undefined`.
 *
 * Failing loudly on an unknown category matches how this codebase already treats
 * an unknown generator slug: a config that names something that does not exist is
 * a config to reject, not to paper over with a default.
 */
export function selectFormat(category: ProductCategory): FormatConfig {
  if (!Object.hasOwn(FORMAT_MAP, category)) {
    throw new Error(
      `unknown product category ${JSON.stringify(category)} — known categories: ${Object.keys(FORMAT_MAP).join(', ')}`,
    );
  }
  return FORMAT_MAP[category];
}
