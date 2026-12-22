import { z } from 'zod';
import { JOB_LANES } from '../shared/types.js';

// Engine-wide settings (config.json). Per-channel settings live in channels/*.json.

const posInt = z.number().int().positive();
const nonNegInt = z.number().int().nonnegative();
/** Repo-relative or absolute; resolved to an absolute native path on load. */
const path = z.string();
const hexColor = z.string().regex(/^#[0-9a-fA-F]{6}$/);

export const configSchema = z.strictObject({
  paths: z.strictObject({
    state: path,
    data: path,
    out: path,
    channels: path,
  }),
  /** Executables. A bare name ("ffmpeg") is looked up on PATH. */
  bin: z.strictObject({
    ffmpeg: z.string(),
    ffprobe: z.string(),
  }),
  queue: z.strictObject({
    poll_ms: posInt,
    lease_s: posInt,
    lanes: z.strictObject(
      Object.fromEntries(JOB_LANES.map((l) => [l, nonNegInt])) as {
        [K in (typeof JOB_LANES)[number]]: typeof nonNegInt;
      },
    ),
    max_attempts: posInt,
    backoff_base_s: nonNegInt,
  }),
  llm: z.strictObject({
    model: z.string(),
    /** USD per million tokens, for spend tracking only. */
    price_in_per_mtok: z.number().nonnegative(),
    price_out_per_mtok: z.number().nonnegative(),
    price_cache_read_per_mtok: z.number().nonnegative(),
    /** 5-minute cache write. */
    price_cache_write_per_mtok: z.number().nonnegative(),
  }),
  render: z.strictObject({
    width: posInt,
    height: posInt,
    fps: posInt,
    encode: z.strictObject({
      codec: z.enum(['libx264', 'h264_nvenc']),
      preset: z.string(),
      crf: nonNegInt,
      maxBitrate: z.string(),
      audioBitrate: z.string(),
      lufs: z.number(),
      truePeak: z.number(),
    }),
    captions: z.strictObject({
      font: z.string(),
      size: posInt,
      centerY: posInt,
      color: hexColor,
      highlight: hexColor,
      outline: nonNegInt,
      uppercase: z.boolean(),
    }),
  }),
});

export type Config = z.infer<typeof configSchema>;
