// The upload file: the assembled render → H.264 + AAC, loudness-normalised, optional burned
// captions, +faststart.

export interface Loudness {
  input_i: string;
  input_tp: string;
  input_lra: string;
  input_thresh: string;
  target_offset: string;
}

export interface ExportEncode {
  codec: 'libx264' | 'h264_nvenc';
  preset: string;
  crf: number;
  maxBitrate: string;
  audioBitrate: string;
  lufs: number;
  truePeak: number;
}

const loudnormBase = (e: ExportEncode): string => `loudnorm=I=${e.lufs}:TP=${e.truePeak}:LRA=11`;

/** Pass 1: measure the render's loudness (prints JSON on stderr). */
export function loudnessArgs(input: string, e: ExportEncode): string[] {
  return [
    '-hide_banner',
    '-nostdin',
    '-nostats',
    '-i',
    input,
    '-vn',
    '-af',
    `${loudnormBase(e)}:print_format=json`,
    '-f',
    'null',
    '-',
  ];
}

/** The loudnorm JSON block at the end of pass 1's stderr. */
export function parseLoudness(stderr: string): Loudness {
  const start = stderr.lastIndexOf('{');
  const end = stderr.lastIndexOf('}');
  if (start < 0 || end < start) throw new Error('loudnorm printed no measurement');
  const j = JSON.parse(stderr.slice(start, end + 1)) as Record<string, string>;
  for (const k of ['input_i', 'input_tp', 'input_lra', 'input_thresh', 'target_offset']) {
    if (!(k in j) || !Number.isFinite(Number(j[k])))
      throw new Error(`loudnorm measurement missing ${k}`);
  }
  return j as unknown as Loudness;
}

/**
 * Pass 2 + encode. `assFile` is a bare file name in the working directory (ffmpeg filter paths
 * can't take a Windows drive colon unescaped, so the caller runs ffmpeg with cwd = its folder).
 */
export function exportArgs(
  input: string,
  out: string,
  m: Loudness,
  e: ExportEncode,
  assFile: string | null,
): string[] {
  // loudnorm's linear pass + AAC overshoot landed at −0.6 dBTP on a −1 target; a sample-peak
  // limiter 0.5 dB under the target keeps the encoded true peak below it.
  const ceiling = (10 ** ((e.truePeak - 0.5) / 20)).toFixed(4);
  const af = `${loudnormBase(e)}:measured_I=${m.input_i}:measured_TP=${m.input_tp}:measured_LRA=${m.input_lra}:measured_thresh=${m.input_thresh}:offset=${m.target_offset}:linear=true,alimiter=limit=${ceiling}:level=false:attack=5:release=50,aresample=48000`;
  const vf = ['format=yuv420p', ...(assFile ? [`ass=${assFile}`] : [])].join(',');
  const video =
    e.codec === 'h264_nvenc'
      ? // GPU: constant quality (-cq with -b:v 0) under the same VBV cap; hq tuning + spatial AQ keep
        // flat backgrounds clean
        [
          '-c:v',
          'h264_nvenc',
          '-preset',
          'p6',
          '-tune',
          'hq',
          '-rc',
          'vbr',
          '-cq',
          String(e.crf),
          '-b:v',
          '0',
          '-spatial-aq',
          '1',
          '-maxrate',
          e.maxBitrate,
          '-bufsize',
          doubled(e.maxBitrate),
          '-profile:v',
          'high',
        ]
      : [
          '-c:v',
          'libx264',
          '-preset',
          e.preset,
          '-crf',
          String(e.crf),
          '-maxrate',
          e.maxBitrate,
          '-bufsize',
          doubled(e.maxBitrate),
          '-profile:v',
          'high',
        ];
  return [
    '-hide_banner',
    '-nostdin',
    '-y',
    '-v',
    'error',
    '-progress',
    'pipe:1',
    '-nostats',
    '-i',
    input,
    '-map',
    '0:v:0',
    '-map',
    '0:a:0?',
    '-vf',
    vf,
    ...video,
    '-pix_fmt',
    'yuv420p',
    '-af',
    af,
    '-c:a',
    'aac',
    '-b:a',
    e.audioBitrate,
    '-ar',
    '48000',
    '-ac',
    '2',
    '-movflags',
    '+faststart',
    out,
  ];
}

/** "16M" → "32M" (VBV buffer = 2 × max rate). */
function doubled(rate: string): string {
  const m = /^(\d+(?:\.\d+)?)([kKmM]?)$/.exec(rate);
  return m ? `${Number(m[1]) * 2}${m[2] ?? ''}` : rate;
}

/** Cover: one full-size frame (no captions) at `atS`. */
export function coverArgs(input: string, atS: number, out: string): string[] {
  return [
    '-hide_banner',
    '-nostdin',
    '-y',
    '-v',
    'error',
    '-ss',
    Math.max(0, atS).toFixed(3),
    '-i',
    input,
    '-frames:v',
    '1',
    '-q:v',
    '2',
    out,
  ];
}
