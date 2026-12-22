// Burned-in captions: voiceover words on the video's timeline, shown a few words at a time with
// the spoken word highlighted (ASS), plus an SRT sidecar.

export interface SeqWord {
  /** Video time, ms. */
  startMs: number;
  endMs: number;
  text: string;
}

export interface Chunk {
  startMs: number;
  endMs: number;
  words: SeqWord[];
}

/** Group words into short on-screen chunks: ≤ maxWords, ≤ maxChars, broken at pauses and sentence ends. */
export function chunkWords(words: SeqWord[], maxWords = 3, maxChars = 16, pauseMs = 450): Chunk[] {
  const chunks: Chunk[] = [];
  let cur: SeqWord[] = [];
  const flush = (): void => {
    if (cur.length === 0) return;
    chunks.push({
      startMs: (cur[0] as SeqWord).startMs,
      endMs: (cur[cur.length - 1] as SeqWord).endMs,
      words: cur,
    });
    cur = [];
  };
  for (const w of words) {
    const prev = cur[cur.length - 1];
    const chars = cur.reduce((n, x) => n + x.text.length + 1, 0) + w.text.length;
    if (prev && (cur.length >= maxWords || chars > maxChars || w.startMs - prev.endMs > pauseMs))
      flush();
    cur.push(w);
    if (/[.!?…]["')\]]?$/.test(w.text)) flush();
  }
  flush();
  // close tiny gaps so captions don't flicker between chunks
  for (let i = 0; i < chunks.length - 1; i++) {
    const a = chunks[i] as Chunk;
    const b = chunks[i + 1] as Chunk;
    if (b.startMs - a.endMs < 300) a.endMs = b.startMs;
  }
  return chunks;
}

export interface CaptionStyle {
  font: string;
  size: number;
  /** Centre of the caption block, sequence pixels from the top. */
  centerY: number;
  /** #rrggbb */
  color: string;
  highlight: string;
  outline: number;
  uppercase: boolean;
}

const assColor = (hex: string): string => {
  const h = hex.replace('#', '');
  return `&H00${h.slice(4, 6)}${h.slice(2, 4)}${h.slice(0, 2)}`.toUpperCase();
};

const assTime = (ms: number): string => {
  const cs = Math.max(0, Math.round(ms / 10));
  const h = Math.floor(cs / 360000);
  const m = Math.floor((cs % 360000) / 6000);
  const s = Math.floor((cs % 6000) / 100);
  return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(cs % 100).padStart(2, '0')}`;
};

const clean = (t: string, upper: boolean): string => {
  const s = t.replace(/[{}\\]/g, '');
  return upper ? s.toUpperCase() : s;
};

/** ASS for a 1080×1920 frame: one event per word, the chunk shown with that word highlighted. */
export function buildAss(chunks: Chunk[], st: CaptionStyle, width = 1080, height = 1920): string {
  const marginV = Math.max(0, Math.round(height - st.centerY - st.size * 0.6));
  const head = [
    '[Script Info]',
    'ScriptType: v4.00+',
    `PlayResX: ${width}`,
    `PlayResY: ${height}`,
    'WrapStyle: 2',
    'ScaledBorderAndShadow: yes',
    '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    `Style: Cap,${st.font},${st.size},${assColor(st.color)},${assColor(st.color)},&H00000000,&H64000000,-1,0,0,0,100,100,0,0,1,${st.outline},2,2,70,70,${marginV},1`,
    '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
  ];
  const events: string[] = [];
  for (const c of chunks) {
    c.words.forEach((w, i) => {
      const start = i === 0 ? c.startMs : w.startMs;
      const end = i === c.words.length - 1 ? c.endMs : (c.words[i + 1] as SeqWord).startMs;
      if (end <= start) return;
      const text = c.words
        .map((x, j) =>
          j === i
            ? `{\\c${assColor(st.highlight)}}${clean(x.text, st.uppercase)}{\\c${assColor(st.color)}}`
            : clean(x.text, st.uppercase),
        )
        .join(' ');
      events.push(`Dialogue: 0,${assTime(start)},${assTime(end)},Cap,,0,0,0,,${text}`);
    });
  }
  return [...head, ...events, ''].join('\n');
}

const srtTime = (ms: number): string => {
  const t = Math.max(0, Math.round(ms));
  const h = Math.floor(t / 3_600_000);
  const m = Math.floor((t % 3_600_000) / 60_000);
  const s = Math.floor((t % 60_000) / 1000);
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')},${String(t % 1000).padStart(3, '0')}`;
};

/** SRT sidecar: one cue per chunk. */
export function buildSrt(chunks: Chunk[]): string {
  return chunks
    .map(
      (c, i) =>
        `${i + 1}\n${srtTime(c.startMs)} --> ${srtTime(c.endMs)}\n${c.words.map((w) => w.text).join(' ')}\n`,
    )
    .join('\n');
}
