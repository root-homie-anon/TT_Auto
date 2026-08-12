/**
 * The video provider seam — see `docs/architecture/video-provider.md`.
 *
 * Pure by design: this module declares the interface every generator implements
 * and the two decisions the caller makes around it (which generator runs,
 * whether a failure may fall back, whether a product is an A/B sample). No
 * ffmpeg, no filesystem, no config read — so all of it is testable without a
 * provider existing.
 */

import type { TextOverlay } from '../shared/types.js';

/**
 * `AssemblyInput` plus the product it belongs to. Deliberately the existing
 * shape rather than a richer one — a generative provider that needs a prompt or
 * a style token can read it off the script by `productId`.
 */
export interface VideoRequest {
  productId: string;
  images: string[];
  voiceoverPath: string | null;
  hookText: string;
  hookDisplaySeconds: number;
  overlays: TextOverlay[];
  outputPath: string;
  thumbnailPath: string;
  totalDuration: number;
}

export type VideoFailure =
  | { kind: 'unavailable' } // provider not configured / no credential / down
  | { kind: 'rejected' } // provider refused this input (content, duration, aspect)
  | { kind: 'timeout' }
  | { kind: 'error' }; // everything else

/**
 * Named `GenerationResult`, not `VideoResult` as the design sketched it —
 * `VideoResult` is already the manifest record in `shared/types.ts`, and
 * `produceVideo` handles both at once.
 */
export interface GenerationResult {
  ok: boolean;
  /** Which provider actually produced the file. Never the requested one on fallback. */
  producedBy: string;
  /** Set when ok=false. Classified, not free text — drives fallback vs abort. */
  failure?: VideoFailure;
}

export interface VideoGenerator {
  readonly name: string;
  /** Batch-level readiness, run once per batch. Mirrors `checkFfmpeg()`. */
  isAvailable(): Promise<boolean>;
  generate(request: VideoRequest): Promise<GenerationResult>;
}

/** The slice of `config.video` selection reads. */
export interface GeneratorSelectionConfig {
  primaryGenerator: string;
  fallbackGenerator: string;
}

export interface GeneratorSelection {
  primary: VideoGenerator;
  fallback: VideoGenerator | null;
}

/**
 * Only `unavailable` and `timeout` fall back.
 *
 * A blanket "fall back on any failure" converts a content rejection into a
 * silent publish of the same content by another route — precisely the check the
 * rejection was. `error` leaves an unknown state that may have partially written
 * the output path, so it does not fall back either.
 */
export function shouldFallback(failure: VideoFailure): boolean {
  return failure.kind === 'unavailable' || failure.kind === 'timeout';
}

/**
 * Resolve the configured slugs against the registry.
 *
 * Throws on an unknown slug rather than degrading to the slideshow: silently
 * running something the operator did not name is how `config.json` came to
 * advertise a Kling integration that does not exist. A registered-but-
 * unavailable primary is NOT a config error — that surfaces as `unavailable` at
 * generate time, which is what fallback exists for, and is what lets a machine
 * with no provider credential run the whole pipeline.
 */
export function selectGenerator(
  config: GeneratorSelectionConfig,
  registry: readonly VideoGenerator[],
): GeneratorSelection {
  const primary = findGenerator(config.primaryGenerator, registry, 'primaryGenerator');

  // An empty slug is the honest way to say "no fallback"; naming the primary
  // twice says the same thing and is how the shipped default expresses it.
  if (!config.fallbackGenerator || config.fallbackGenerator === config.primaryGenerator) {
    return { primary, fallback: null };
  }

  return {
    primary,
    fallback: findGenerator(config.fallbackGenerator, registry, 'fallbackGenerator'),
  };
}

function findGenerator(
  slug: string,
  registry: readonly VideoGenerator[],
  key: string,
): VideoGenerator {
  const found = registry.find((generator) => generator.name === slug);
  if (found) return found;
  const names = registry.map((generator) => generator.name).join(', ') || '(none registered)';
  throw new Error(`video.${key}: unknown generator "${slug}". Registered: ${names}`);
}

/**
 * Deterministic A/B split — a stable hash of `productId`, never `Math.random()`.
 *
 * Determinism matters twice: a product the retry sweep picks up again must land
 * in the same arm both times, or the comparison is polluted by re-rolls; and the
 * suite can pin the split without stubbing randomness.
 */
export function shouldSampleAlternate(productId: string, rate: number): boolean {
  if (!Number.isFinite(rate) || rate <= 0) return false;
  if (rate >= 1) return true;
  return hashToUnitInterval(productId) < rate;
}

/** FNV-1a, 32-bit — small, stable across runs, and no dependency. */
function hashToUnitInterval(value: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < value.length; i += 1) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0) / 0x100000000;
}
