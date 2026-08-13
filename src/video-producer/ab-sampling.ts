/**
 * A/B sampling (D3d) — see `docs/architecture/video-provider.md` §7.
 *
 * When a product is sampled, both generators run and both files are kept, so a
 * human can compare them. Only the primary's output enters the posting queue;
 * the alternate sits beside it on disk and is recorded on the manifest. There
 * is no quality metric in this repo that could justify auto-selecting a winner,
 * and §11 says so explicitly.
 *
 * Pure, like `provider.ts`: the decisions and the path arithmetic live here,
 * the generation lives in `index.ts`.
 */

import { shouldSampleAlternate, type GeneratorSelection, type VideoGenerator, type VideoRequest } from './provider.js';

/** Sampling is off unless config says otherwise. It doubles cost per sample. */
export const DEFAULT_AB_SAMPLE_RATE = 0;

export type AlternateSkipReason =
  | 'sampling-off'
  | 'not-sampled'
  | 'no-alternate-generator'
  | 'primary-fell-back';

export type AlternatePlan =
  | { run: false; reason: AlternateSkipReason }
  | { run: true; generator: VideoGenerator };

/**
 * Whether this product gets a second arm, and against whom.
 *
 * The alternate IS the configured fallback — the registry has exactly two
 * roles, so there is no third generator to compare against. With one generator
 * registered, `selectGenerator` returns `fallback: null` and sampling cannot
 * happen at any rate; that is reported rather than silently ignored, because an
 * operator who set a rate above zero and gets nothing deserves to know the
 * config, not the code, is why.
 *
 * `producedBy` gates the last case: if the primary failed and the fallback
 * carried the file, the "alternate" would be the generator that just produced
 * it. Running it again would compare a video against itself at double the cost.
 */
export function planAlternate(
  selection: GeneratorSelection,
  productId: string,
  rate: number,
  producedBy: string,
): AlternatePlan {
  if (!Number.isFinite(rate) || rate <= 0) return { run: false, reason: 'sampling-off' };
  if (!shouldSampleAlternate(productId, rate)) return { run: false, reason: 'not-sampled' };
  if (!selection.fallback) return { run: false, reason: 'no-alternate-generator' };
  if (producedBy !== selection.primary.name) return { run: false, reason: 'primary-fell-back' };
  return { run: true, generator: selection.fallback };
}

/**
 * Insert `.alt` before the final extension: `123-final.mp4` →
 * `123-final.alt.mp4`.
 *
 * The design sketched `<outputPath>.alt.mp4`, which yields `.mp4.alt.mp4`. A
 * doubled extension is a real hazard rather than a cosmetic one — it reads as a
 * half-written temp artifact to a human scanning the output directory, and any
 * future `*.mp4` sweep would count one video twice. Same file, unambiguous
 * name. A path with no extension gets the suffix appended.
 */
export function withAltSuffix(path: string): string {
  const slash = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'));
  const dot = path.lastIndexOf('.');
  if (dot <= slash + 1) return `${path}.alt`;
  return `${path.slice(0, dot)}.alt${path.slice(dot)}`;
}

/**
 * The same request, writing somewhere else.
 *
 * The thumbnail is redirected too, and that is not incidental: both generators
 * write a thumbnail, so sharing the path would leave the primary's video
 * beside the alternate's thumbnail. Sampling must not corrupt the arm that
 * ships.
 */
export function alternateRequest(request: VideoRequest): VideoRequest {
  return {
    ...request,
    outputPath: withAltSuffix(request.outputPath),
    thumbnailPath: withAltSuffix(request.thumbnailPath),
  };
}
