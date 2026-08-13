/**
 * The ffmpeg slideshow behind the `VideoGenerator` interface (D3b) — see
 * `docs/architecture/video-provider.md`.
 *
 * Pure adapter. It adds no behaviour: `isAvailable()` is `checkFfmpeg()` and
 * `generate()` is `assembleVideo()` with the result classified. `produceVideo`
 * still calls `assembleVideo` directly — D3c is what routes it through the
 * registry — so this ships with the existing suite untouched.
 */

import { assembleVideo, checkFfmpeg, type AssemblyInput } from './assembler.js';
import type { GenerationResult, VideoGenerator, VideoRequest } from './provider.js';

/**
 * The registry slug. Matches `config.json` `video.fallbackGenerator`, which has
 * read `"ffmpeg-slideshow"` since before anything resolved it.
 */
export const SLIDESHOW_GENERATOR_NAME = 'ffmpeg-slideshow';

/**
 * The two functions the adapter stands on, injectable so the seam is testable
 * without ffmpeg on PATH. Production callers use the default.
 */
export interface SlideshowDependencies {
  assemble: (input: AssemblyInput) => Promise<boolean>;
  check: () => Promise<boolean>;
}

const DEFAULT_DEPENDENCIES: SlideshowDependencies = {
  assemble: assembleVideo,
  check: checkFfmpeg,
};

/**
 * Drop `productId` to get the assembler's input.
 *
 * `VideoRequest` is defined as `AssemblyInput` plus `productId`, so this is a
 * field-by-field copy rather than a spread: if `AssemblyInput` gains a field,
 * this fails to compile instead of silently passing a request through with the
 * new field missing.
 */
export function toAssemblyInput(request: VideoRequest): AssemblyInput {
  return {
    images: request.images,
    voiceoverPath: request.voiceoverPath,
    hookText: request.hookText,
    hookDisplaySeconds: request.hookDisplaySeconds,
    overlays: request.overlays,
    outputPath: request.outputPath,
    thumbnailPath: request.thumbnailPath,
    totalDuration: request.totalDuration,
  };
}

/**
 * A failed assembly is classified `error`, never `unavailable` or `timeout`.
 *
 * `assembleVideo` returns a bare boolean, collapsing "ffmpeg is not installed",
 * "ffmpeg exited non-zero", and "ffmpeg hit `FFMPEG_TIMEOUT_MS`" into one
 * `false`. The adapter genuinely cannot tell them apart, so it picks the
 * classification that is safe when wrong: `error` is the one kind that does not
 * fall back (§5), and a half-written `outputPath` after a mid-encode failure is
 * exactly the unknown state that rule exists for. Reporting `timeout` on a
 * guess would hand a partially-written file to a fallback path.
 *
 * Distinguishing them properly means widening `assembleVideo`'s return type,
 * which would change existing behaviour and tests — out of scope for a step
 * specified as a pure refactor. `isAvailable()` already covers the common
 * "ffmpeg is missing" case at batch level, before any of this runs.
 */
export function createSlideshowGenerator(
  dependencies: SlideshowDependencies = DEFAULT_DEPENDENCIES,
): VideoGenerator {
  return {
    name: SLIDESHOW_GENERATOR_NAME,

    async isAvailable(): Promise<boolean> {
      return dependencies.check();
    },

    async generate(request: VideoRequest): Promise<GenerationResult> {
      const ok = await dependencies.assemble(toAssemblyInput(request));
      if (ok) {
        return { ok: true, producedBy: SLIDESHOW_GENERATOR_NAME };
      }
      return {
        ok: false,
        producedBy: SLIDESHOW_GENERATOR_NAME,
        failure: { kind: 'error' },
      };
    },
  };
}
