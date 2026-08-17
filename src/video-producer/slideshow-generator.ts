/**
 * The ffmpeg slideshow behind the `VideoGenerator` interface (D3b) — see
 * `docs/architecture/video-provider.md`.
 *
 * Pure adapter. It adds no behaviour: `isAvailable()` is `checkFfmpeg()` and
 * `generate()` is `assembleVideo()` with the result classified. D3c routed
 * `produceVideo` through the registry, so this is the path every slideshow
 * render now takes.
 */

import {
  assembleVideo,
  checkFfmpeg,
  type AssemblyFailureReason,
  type AssemblyInput,
  type AssemblyOutcome,
} from './assembler.js';
import type { GenerationResult, VideoFailure, VideoGenerator, VideoRequest } from './provider.js';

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
  assemble: (input: AssemblyInput) => Promise<AssemblyOutcome>;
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
 * An assembly failure in the `VideoFailure` vocabulary (§5).
 *
 * D3b classified every failure as `error`, because `assembleVideo` returned a
 * bare boolean and the adapter genuinely could not tell "ffmpeg is not
 * installed" from "ffmpeg exited non-zero" from "ffmpeg timed out". The
 * assembler now reports which, so the guess is gone and the three that should
 * fall back can.
 *
 * The mapping, and why each lands where it does:
 *
 * - `ffmpeg-missing` → **unavailable**. The binary is not on PATH. Another
 *   generator may well be, so this falls back. This is the batch-level
 *   `isAvailable()` case caught mid-batch instead, which is reachable when
 *   ffmpeg goes away between the check and the encode.
 * - `ffmpeg-timeout` → **timeout**. Falls back. The output may be half
 *   written, which is exactly why D3b refused to guess this kind; it is safe
 *   now only because it is no longer a guess, and because the fallback writes
 *   the same `outputPath` (overwriting the partial) or the product fails
 *   outright and the file is never read.
 * - `no-images` / `images-missing` → **rejected**. The input is unusable, not
 *   the generator. Handing the same empty image list to a second generator
 *   would fail identically, one encode later, so `rejected` correctly refuses
 *   to fall back.
 * - `ffmpeg-failed` / `output-missing` / `output-empty` → **error**. ffmpeg
 *   ran and something is wrong that a retry elsewhere will not fix, or the
 *   result is in an unknown state. Does not fall back.
 */
export function classifyAssemblyFailure(reason: AssemblyFailureReason): VideoFailure {
  switch (reason) {
    case 'ffmpeg-missing':
      return { kind: 'unavailable' };
    case 'ffmpeg-timeout':
      return { kind: 'timeout' };
    case 'no-images':
    case 'images-missing':
      return { kind: 'rejected' };
    case 'ffmpeg-failed':
    case 'output-missing':
    case 'output-empty':
      return { kind: 'error' };
  }
}

export function createSlideshowGenerator(
  dependencies: SlideshowDependencies = DEFAULT_DEPENDENCIES,
): VideoGenerator {
  return {
    name: SLIDESHOW_GENERATOR_NAME,

    async isAvailable(): Promise<boolean> {
      return dependencies.check();
    },

    async generate(request: VideoRequest): Promise<GenerationResult> {
      const outcome = await dependencies.assemble(toAssemblyInput(request));
      if (outcome.ok) {
        return { ok: true, producedBy: SLIDESHOW_GENERATOR_NAME };
      }
      return {
        ok: false,
        producedBy: SLIDESHOW_GENERATOR_NAME,
        failure: classifyAssemblyFailure(outcome.reason),
      };
    },
  };
}
