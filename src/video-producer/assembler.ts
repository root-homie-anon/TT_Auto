import { execFile } from 'child_process';
import { existsSync, statSync } from 'fs';
import { buildFfmpegArgs, buildThumbnailArgs } from './ffmpeg-commands.js';
import type { TextOverlay } from '../shared/types.js';

const FFMPEG_TIMEOUT_MS = 120_000;

export interface AssemblyInput {
  images: string[];
  voiceoverPath: string | null;
  hookText: string;
  hookDisplaySeconds: number;
  overlays: TextOverlay[];
  outputPath: string;
  thumbnailPath: string;
  totalDuration: number;
}

/**
 * Why an assembly did not produce a video.
 *
 * These are kept separate because the caller's fallback decision differs by
 * kind: a missing binary or a timeout is worth handing to another generator,
 * an unusable input or a corrupt output is not. Collapsing them (which this
 * module did until now, into a bare `false`) forced `slideshow-generator` to
 * classify every failure as `error` and never fall back.
 */
export type AssemblyFailureReason =
  | 'no-images'
  | 'images-missing'
  | 'ffmpeg-missing'
  | 'ffmpeg-timeout'
  | 'ffmpeg-failed'
  | 'output-missing'
  | 'output-empty';

export type AssemblyOutcome = { ok: true } | { ok: false; reason: AssemblyFailureReason };

/** The subset of failure reasons a single ffmpeg invocation can produce. */
export type FfmpegFailureReason = 'ffmpeg-missing' | 'ffmpeg-timeout' | 'ffmpeg-failed';

/**
 * What `execFile` hands back on failure. Structural rather than Node's
 * `ExecFileException` so the `proc.on('error')` path, which carries a plain
 * `Error`, satisfies it too.
 */
type ExecFileError = Error & { code?: string | number | null; killed?: boolean };

/**
 * Which of the three ffmpeg failures an `execFile` error represents.
 *
 * `code` is the string `'ENOENT'` when the binary is not on PATH and the
 * numeric exit status otherwise, so the string comparison is what separates
 * "not installed" from "exited 1".
 *
 * `killed` is set by `execFile` when it terminates the child itself, which
 * here only ever happens on `FFMPEG_TIMEOUT_MS` — it is the only killer
 * configured. An external `SIGKILL` would also read as a timeout; that is
 * accepted, because a caller reacting to an outside kill by retrying on a
 * different generator is the same thing it should do for a real timeout.
 *
 * Order matters: a timed-out process also carries a signal-shaped `code`, so
 * the ENOENT check has to run first.
 */
export function classifyFfmpegError(error: ExecFileError): FfmpegFailureReason {
  if (error.code === 'ENOENT') return 'ffmpeg-missing';
  if (error.killed === true) return 'ffmpeg-timeout';
  return 'ffmpeg-failed';
}

type FfmpegOutcome = { ok: true } | { ok: false; reason: FfmpegFailureReason };

function runFfmpeg(args: string[]): Promise<FfmpegOutcome> {
  return new Promise<FfmpegOutcome>((resolve) => {
    const proc = execFile(
      'ffmpeg',
      args,
      { timeout: FFMPEG_TIMEOUT_MS, maxBuffer: 10 * 1024 * 1024 },
      (error, _stdout, stderr) => {
        if (error) {
          const reason = classifyFfmpegError(error);
          console.error(`[assembler] ffmpeg ${reason}: ${error.message}`);
          if (stderr) {
            const lastLines = stderr.split('\n').slice(-5).join('\n');
            console.error(`[assembler] ffmpeg stderr (last 5 lines):\n${lastLines}`);
          }
          resolve({ ok: false, reason });
          return;
        }
        resolve({ ok: true });
      },
    );

    proc.on('error', (err) => {
      const reason = classifyFfmpegError(err);
      console.error(`[assembler] Failed to spawn ffmpeg: ${err.message}`);
      resolve({ ok: false, reason });
    });
  });
}

export async function checkFfmpeg(): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    execFile('ffmpeg', ['-version'], { timeout: 5000 }, (error) => {
      if (error) {
        console.error('[assembler] ffmpeg is not installed or not in PATH');
        resolve(false);
      } else {
        resolve(true);
      }
    });
  });
}

export async function assembleVideo(input: AssemblyInput): Promise<AssemblyOutcome> {
  const {
    images,
    voiceoverPath,
    hookText,
    hookDisplaySeconds,
    overlays,
    outputPath,
    thumbnailPath,
    totalDuration,
  } = input;

  if (images.length === 0) {
    console.error('[assembler] No images provided');
    return { ok: false, reason: 'no-images' };
  }

  // Filter to images that actually exist
  const validImages = images.filter((img) => existsSync(img));
  if (validImages.length === 0) {
    console.error('[assembler] None of the provided images exist on disk');
    return { ok: false, reason: 'images-missing' };
  }

  const secondsPerImage = totalDuration / validImages.length;

  console.log(`[assembler] Building video: ${validImages.length} images, ${totalDuration}s total`);

  const args = buildFfmpegArgs({
    images: validImages,
    secondsPerImage,
    voiceoverPath: voiceoverPath && existsSync(voiceoverPath) ? voiceoverPath : null,
    hookText,
    hookDisplaySeconds,
    overlays,
    outputPath,
    totalDuration,
  });

  const videoOutcome = await runFfmpeg(args);
  if (!videoOutcome.ok) return videoOutcome;

  // Verify output
  if (!existsSync(outputPath)) {
    console.error('[assembler] Video file not created');
    return { ok: false, reason: 'output-missing' };
  }

  const stat = statSync(outputPath);
  if (stat.size === 0) {
    console.error('[assembler] Video file is empty');
    return { ok: false, reason: 'output-empty' };
  }

  console.log(
    `[assembler] Video created: ${outputPath} (${(stat.size / 1024 / 1024).toFixed(1)}MB)`,
  );

  // Extract thumbnail
  const thumbArgs = buildThumbnailArgs(outputPath, thumbnailPath);
  const thumbOutcome = await runFfmpeg(thumbArgs);
  if (!thumbOutcome.ok) {
    // Non-critical on purpose: the video exists and is non-empty by this point,
    // so a missing thumbnail is not worth failing (or falling back) over.
    console.log('[assembler] Thumbnail extraction failed (non-critical)');
  }

  return { ok: true };
}
