import { z } from 'zod';

// ffprobe output → the subset we use.

export class ProbeError extends Error {
  override name = 'ProbeError';
}

export function probeArgs(file: string): string[] {
  return ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', file];
}

const num = z.union([z.string(), z.number()]).transform((v) => Number(v));
const streamSchema = z.looseObject({
  index: z.number(),
  codec_type: z.string(),
  codec_name: z.string().optional(),
  width: z.number().optional(),
  height: z.number().optional(),
  avg_frame_rate: z.string().optional(),
  r_frame_rate: z.string().optional(),
  start_time: num.optional(),
  duration: num.optional(),
  sample_rate: num.optional(),
  channels: z.number().optional(),
  disposition: z.looseObject({ default: z.number().optional() }).optional(),
});
const probeSchema = z.looseObject({
  streams: z.array(streamSchema),
  format: z.looseObject({
    duration: num.optional(),
    start_time: num.optional(),
    format_name: z.string(),
  }),
});

export interface MediaInfo {
  format: string;
  video: {
    index: number;
    codec: string;
    width: number;
    height: number;
    fps: number;
    startS: number;
  };
  audio: { index: number; codec: string; sampleRate: number; channels: number; startS: number };
  durationMs: number;
  audioDelayMs: number;
}

function parseRate(r: string | undefined): number {
  if (!r) return 0;
  const [n, d] = r.split('/').map(Number);
  return n !== undefined && d ? n / d : Number(r) || 0;
}

export function parseProbe(json: string): MediaInfo {
  const raw = probeSchema.parse(JSON.parse(json));
  const pick = (type: string): z.infer<typeof streamSchema> | undefined => {
    const all = raw.streams.filter((s) => s.codec_type === type);
    return all.find((s) => s.disposition?.default === 1) ?? all[0];
  };
  const v = pick('video');
  const a = pick('audio');
  if (!v) throw new ProbeError('no video stream');
  if (!a) throw new ProbeError('no audio stream');

  const fps = parseRate(v.avg_frame_rate) || parseRate(v.r_frame_rate);
  if (!(fps > 0)) throw new ProbeError('cannot determine video frame rate');
  const vStart = Number.isFinite(v.start_time) ? (v.start_time as number) : 0;
  const aStart = Number.isFinite(a.start_time) ? (a.start_time as number) : 0;
  const fmtStart = Number.isFinite(raw.format.start_time) ? (raw.format.start_time as number) : 0;
  const durS =
    v.duration !== undefined && Number.isFinite(v.duration)
      ? v.duration
      : (raw.format.duration ?? NaN) - (vStart - fmtStart);
  if (!(durS > 0)) throw new ProbeError('cannot determine duration');

  return {
    format: raw.format.format_name,
    video: {
      index: v.index,
      codec: v.codec_name ?? 'unknown',
      width: v.width ?? 0,
      height: v.height ?? 0,
      fps,
      startS: vStart,
    },
    audio: {
      index: a.index,
      codec: a.codec_name ?? 'unknown',
      sampleRate: a.sample_rate ?? 0,
      channels: a.channels ?? 0,
      startS: aStart,
    },
    durationMs: Math.round(durS * 1000),
    audioDelayMs: Math.round((aStart - vStart) * 1000),
  };
}
