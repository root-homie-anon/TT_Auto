import { describe, expect, it } from 'vitest';
import { buildAss, buildSrt, chunkWords } from '../src/ffmpeg/captions.js';
import { exportArgs, parseLoudness } from '../src/ffmpeg/export.js';

describe('captions', () => {
  const seq = [
    { startMs: 0, endMs: 200, text: 'He' },
    { startMs: 250, endMs: 500, text: 'said' },
    { startMs: 550, endMs: 800, text: 'no.' },
    { startMs: 900, endMs: 1100, text: 'Then' },
    { startMs: 2000, endMs: 2200, text: 'later' },
  ];

  it('chunks a few words at a time, breaking at pauses and sentence ends', () => {
    expect(chunkWords(seq).map((c) => c.words.map((x) => x.text).join(' '))).toEqual([
      'He said no.',
      'Then',
      'later',
    ]);
  });

  it('closes gaps under 300 ms between chunks so captions do not flicker', () => {
    expect(chunkWords(seq)[0]?.endMs).toBe(900);
  });

  const twoWords = chunkWords([
    { startMs: 0, endMs: 300, text: 'water' },
    { startMs: 350, endMs: 700, text: 'filter,' },
  ]);
  const style = {
    font: 'Arial Black',
    size: 78,
    centerY: 1450,
    color: '#ffffff',
    highlight: '#53fc18',
    outline: 6,
    uppercase: true,
  };

  it('writes one ASS event per word with that word highlighted', () => {
    const events = buildAss(twoWords, style)
      .split('\n')
      .filter((l) => l.startsWith('Dialogue:'));
    expect(events.map((e) => e.slice(e.lastIndexOf(',,') + 2))).toEqual([
      '{\\c&H0018FC53}WATER{\\c&H00FFFFFF} FILTER,',
      'WATER {\\c&H0018FC53}FILTER,{\\c&H00FFFFFF}',
    ]);
  });

  it('writes one SRT cue per chunk', () => {
    expect(buildSrt(twoWords)).toBe('1\n00:00:00,000 --> 00:00:00,700\nwater filter,\n');
  });
});

describe('export encode', () => {
  const enc = {
    codec: 'libx264' as const,
    preset: 'slow',
    crf: 18,
    maxBitrate: '16M',
    audioBitrate: '192k',
    lufs: -14,
    truePeak: -1,
  };
  const measured = parseLoudness(
    'junk\n{\n "input_i" : "-15.24",\n "input_tp" : "-0.61",\n "input_lra" : "4.80",\n "input_thresh" : "-25.24",\n "target_offset" : "-0.78"\n}\n',
  );
  const argAfter = (args: string[], flag: string): string | undefined =>
    args[args.indexOf(flag) + 1];

  it('feeds the measured loudness into a linear second pass', () => {
    const af = argAfter(exportArgs('in.mp4', 'out.mp4', measured, enc, null), '-af');
    expect(af).toMatch(/measured_I=-15\.24.*linear=true/);
  });

  it('burns captions when an ASS file is given', () => {
    expect(argAfter(exportArgs('in.mp4', 'out.mp4', measured, enc, 'captions.ass'), '-vf')).toBe(
      'format=yuv420p,ass=captions.ass',
    );
  });

  it('rejects stderr with no loudnorm measurement', () => {
    expect(() => parseLoudness('no json here')).toThrow(/no measurement/);
  });
});
