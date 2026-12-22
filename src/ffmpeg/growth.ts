import type { ExportEncode } from './export.js';

// The pause-lottery picture: item cards flash past in a loop, with the prompt on top, the item's
// name on its card, and the closing question at the end.

/**
 * Time each item stays up. At 200 ms the picture changes 5 times a second, which is at most 2.5
 * flashes: under the 3-per-second limit for photosensitive viewers (WCAG 2.3.1). Do not lower it.
 */
export const ITEM_HOLD_MS = 200;

/** The closing question stays up this long after the voice stops. */
const CLOSING_MS = 2500;

export interface GrowthTimeline {
  holdFrames: number;
  loops: number;
  durationMs: number;
  /** When the closing question appears. */
  closingAtMs: number;
}

/** Whole loops only, so every item is on screen equally long and the odds are what they look like. */
export function growthTimeline(items: number, voiceMs: number, fps: number): GrowthTimeline {
  const holdFrames = Math.ceil((ITEM_HOLD_MS * fps) / 1000);
  const loopMs = (items * holdFrames * 1000) / fps;
  const loops = Math.ceil((voiceMs + CLOSING_MS) / loopMs);
  return { holdFrames, loops, durationMs: loops * loopMs, closingAtMs: voiceMs };
}

export interface CardText {
  prompt: string;
  items: readonly string[];
  closing: string;
}

const assTime = (ms: number): string => {
  const cs = Math.round(ms / 10);
  const two = (n: number): string => String(n).padStart(2, '0');
  return `${Math.floor(cs / 360_000)}:${two(Math.floor(cs / 6000) % 60)}:${two(Math.floor(cs / 100) % 60)}.${two(cs % 100)}`;
};

const clean = (text: string): string => text.replace(/[{}\\]/g, '').replace(/\s+/g, ' ');

/** Prompt, item names and closing question as ASS, in 1080x1920 units whatever the output size. */
export function cardsAss(text: CardText, t: GrowthTimeline, fps: number, font: string): string {
  // Boxed text (BorderStyle 3) stays readable over any picture. Margins keep clear of the app's
  // own buttons on the right and its caption at the bottom.
  const style = (name: string, size: number, align: number, marginV: number): string =>
    `Style: ${name},${font},${size},&H00FFFFFF,&H00FFFFFF,&H00101010,&H00101010,-1,0,0,0,100,100,0,0,3,18,0,${align},90,150,${marginV},1`;
  const line = (from: number, to: number, name: string, content: string): string =>
    `Dialogue: 0,${assTime(from)},${assTime(to)},${name},,0,0,0,,${clean(content)}`;
  const holdMs = (t.holdFrames * 1000) / fps;
  const flashes = Array.from({ length: t.loops * text.items.length }, (_, i) =>
    line(i * holdMs, (i + 1) * holdMs, 'Item', text.items[i % text.items.length] as string),
  );
  return [
    '[Script Info]',
    'ScriptType: v4.00+',
    'PlayResX: 1080',
    'PlayResY: 1920',
    'WrapStyle: 0',
    'ScaledBorderAndShadow: yes',
    '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    style('Prompt', 58, 8, 230),
    style('Item', 76, 2, 640),
    style('Closing', 58, 8, 230),
    '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
    line(0, t.closingAtMs, 'Prompt', text.prompt),
    line(t.closingAtMs, t.durationMs, 'Closing', text.closing),
    ...flashes,
    '',
  ].join('\n');
}

export interface GrowthFrame {
  width: number;
  height: number;
  fps: number;
}

/** Scenes (one per item, in order) + voice → the render. `assFile` is a bare name in ffmpeg's cwd. */
export function growthArgs(
  scenes: readonly string[],
  voice: string,
  assFile: string,
  t: GrowthTimeline,
  frame: GrowthFrame,
  encode: Pick<ExportEncode, 'audioBitrate'>,
  out: string,
): string[] {
  const { width, height, fps } = frame;
  const seconds = (t.durationMs / 1000).toFixed(3);
  const cards = scenes.map(
    (_, i) =>
      `[${i}:v]scale=${width}:${height}:force_original_aspect_ratio=increase,crop=${width}:${height},setsar=1,format=yuv420p,loop=loop=${t.holdFrames - 1}:size=1:start=0,setpts=N/${fps}/TB,fps=${fps},trim=end_frame=${t.holdFrames}[c${i}]`,
  );
  const loopFrames = scenes.length * t.holdFrames;
  const graph = [
    ...cards,
    `${scenes.map((_, i) => `[c${i}]`).join('')}concat=n=${scenes.length}:v=1:a=0,loop=loop=${t.loops - 1}:size=${loopFrames}:start=0,setpts=N/${fps}/TB,ass=${assFile}[v]`,
    `[${scenes.length}:a]aresample=48000,apad[a]`,
  ].join(';');
  return [
    '-hide_banner',
    '-nostdin',
    '-y',
    '-v',
    'error',
    ...scenes.flatMap((s) => ['-i', s]),
    '-i',
    voice,
    '-filter_complex',
    graph,
    '-map',
    '[v]',
    '-map',
    '[a]',
    '-t',
    seconds,
    '-r',
    String(fps),
    // Near-lossless: the export step encodes it again.
    '-c:v',
    'libx264',
    '-preset',
    'veryfast',
    '-crf',
    '12',
    '-pix_fmt',
    'yuv420p',
    '-c:a',
    'aac',
    '-b:a',
    encode.audioBitrate,
    '-ac',
    '2',
    out,
  ];
}
