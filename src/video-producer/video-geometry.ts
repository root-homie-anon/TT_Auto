/**
 * `config.video.targetResolution` and `config.video.targetAspectRatio`, parsed
 * and made load-bearing (D3c) — see `docs/architecture/video-provider.md`.
 *
 * Both keys have shipped in `config.json` since the start while the encoder used
 * a hardcoded `1080x1920`, so an operator could set either one to anything and
 * the pipeline would ignore it. This module is what makes them honest: the
 * resolution drives the filter graph, and the aspect ratio is checked against it
 * rather than being decoration.
 *
 * Pure — no config read, no ffmpeg, no filesystem. Callers pass the two strings.
 */

export interface GeometryConfig {
  targetResolution: string;
  targetAspectRatio: string;
}

export interface VideoGeometry {
  width: number;
  height: number;
  /** `WxH`, normalized — what `zoompan`'s `s=` gets. */
  resolution: string;
  /** `WxH` of the pre-zoompan upscale. See {@link ZOOMPAN_OVERSAMPLE}. */
  sourceScale: string;
}

/**
 * The pre-scale applied before `zoompan`, as a multiple of the target.
 *
 * `zoompan` crops into its input, so feeding it a frame at exactly the output
 * size means every zoomed frame is upscaled from fewer pixels than it displays.
 * The shipped filter oversampled to `1920x3413` for a `1080x1920` target; that
 * is this factor, and a test pins the default's output to those exact numbers so
 * this refactor cannot quietly change what the encoder has been producing.
 */
export const ZOOMPAN_OVERSAMPLE = 16 / 9;

/**
 * How far a resolution's ratio may drift from the declared aspect ratio before
 * it is treated as a contradiction. Loose enough for a rounded dimension
 * (1079x1920), tight enough that 16:9 vs 9:16 can never pass.
 */
const ASPECT_TOLERANCE = 0.01;

export function parseResolution(value: string): { width: number; height: number } {
  const match = /^(\d+)x(\d+)$/.exec(value.trim());
  if (!match) {
    throw new Error(
      `video.targetResolution: expected "<width>x<height>" (e.g. "1080x1920"), got "${value}"`,
    );
  }
  const width = Number(match[1]);
  const height = Number(match[2]);
  if (width <= 0 || height <= 0) {
    throw new Error(`video.targetResolution: dimensions must be positive, got "${value}"`);
  }
  return { width, height };
}

export function parseAspectRatio(value: string): { horizontal: number; vertical: number } {
  const match = /^(\d+):(\d+)$/.exec(value.trim());
  if (!match) {
    throw new Error(
      `video.targetAspectRatio: expected "<w>:<h>" (e.g. "9:16"), got "${value}"`,
    );
  }
  const horizontal = Number(match[1]);
  const vertical = Number(match[2]);
  if (horizontal <= 0 || vertical <= 0) {
    throw new Error(`video.targetAspectRatio: both sides must be positive, got "${value}"`);
  }
  return { horizontal, vertical };
}

export function aspectMatchesResolution(
  resolution: { width: number; height: number },
  aspect: { horizontal: number; vertical: number },
): boolean {
  const declared = aspect.horizontal / aspect.vertical;
  const actual = resolution.width / resolution.height;
  return Math.abs(declared - actual) <= ASPECT_TOLERANCE;
}

/**
 * Parse both keys and refuse to proceed when they disagree.
 *
 * A config that says `9:16` while sizing `1920x1080` is not a preference the
 * encoder can honour halfway — one of the two is a typo, and picking a winner
 * silently produces videos in an orientation the operator did not ask for.
 * Failing here is the same call `selectGenerator` makes on an unknown slug:
 * config that lies should be loud, at startup, not discovered in the output
 * folder.
 */
export function resolveGeometry(config: GeometryConfig): VideoGeometry {
  const { width, height } = parseResolution(config.targetResolution);
  const aspect = parseAspectRatio(config.targetAspectRatio);

  if (!aspectMatchesResolution({ width, height }, aspect)) {
    throw new Error(
      `video.targetResolution "${config.targetResolution}" is not ` +
        `${config.targetAspectRatio} — the two keys disagree. Fix one.`,
    );
  }

  return {
    width,
    height,
    resolution: `${width}x${height}`,
    sourceScale: `${Math.floor(width * ZOOMPAN_OVERSAMPLE)}x${Math.floor(
      height * ZOOMPAN_OVERSAMPLE,
    )}`,
  };
}
