import { describe, it, expect, vi, beforeEach } from 'vitest';

const { execFileMock, existsSyncMock, statSyncMock, buildFfmpegArgsMock, buildThumbnailArgsMock } =
  vi.hoisted(() => ({
    execFileMock: vi.fn(),
    existsSyncMock: vi.fn(),
    statSyncMock: vi.fn(),
    buildFfmpegArgsMock: vi.fn(),
    buildThumbnailArgsMock: vi.fn(),
  }));

vi.mock('child_process', () => ({ execFile: execFileMock }));
vi.mock('fs', () => ({ existsSync: existsSyncMock, statSync: statSyncMock }));

// ffmpeg-commands is a separately-tested pure collaborator; mock it so these
// tests exercise assembler's own orchestration branches, not the arg builders.
vi.mock('../ffmpeg-commands.js', () => ({
  buildFfmpegArgs: buildFfmpegArgsMock,
  buildThumbnailArgs: buildThumbnailArgsMock,
}));

import { assembleVideo, checkFfmpeg, type AssemblyInput } from '../assembler.js';

/** Fake child process handle — assembler only ever calls proc.on('error', …). */
function fakeProc(): { on: ReturnType<typeof vi.fn> } {
  return { on: vi.fn() };
}

/** execFile impl that invokes the completion callback with the given error. */
function execFileImpl(error: Error | null) {
  return (_cmd: string, _args: string[], _opts: unknown, cb: (e: Error | null) => void) => {
    cb(error);
    return fakeProc();
  };
}

const VIDEO_ARGS = ['VIDEO_ARGS'];
const THUMB_ARGS = ['THUMB_ARGS'];

function baseInput(overrides: Partial<AssemblyInput> = {}): AssemblyInput {
  return {
    images: ['a.jpg', 'b.jpg'],
    voiceoverPath: 'vo.mp3',
    hookText: 'hook',
    hookDisplaySeconds: 2,
    overlays: [],
    outputPath: 'out.mp4',
    thumbnailPath: 'thumb.jpg',
    totalDuration: 20,
    ...overrides,
  };
}

/** Configure existsSync to report only the given paths as present on disk. */
function onDisk(...paths: string[]): void {
  const present = new Set(paths);
  existsSyncMock.mockImplementation((p: string) => present.has(p));
}

describe('assembleVideo', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    buildFfmpegArgsMock.mockReturnValue(VIDEO_ARGS);
    buildThumbnailArgsMock.mockReturnValue(THUMB_ARGS);
    statSyncMock.mockReturnValue({ size: 1024 });
    execFileMock.mockImplementation(execFileImpl(null));
  });

  it('returns false and never spawns ffmpeg when no images are provided', async () => {
    onDisk();
    const ok = await assembleVideo(baseInput({ images: [] }));
    expect(ok).toBe(false);
    expect(execFileMock).not.toHaveBeenCalled();
  });

  it('returns false and never spawns ffmpeg when none of the images exist on disk', async () => {
    onDisk(); // nothing present
    const ok = await assembleVideo(baseInput({ images: ['x.jpg', 'y.jpg'] }));
    expect(ok).toBe(false);
    expect(execFileMock).not.toHaveBeenCalled();
  });

  it('filters to on-disk images and passes secondsPerImage = totalDuration / validCount', async () => {
    onDisk('a.jpg', 'b.jpg', 'vo.mp3', 'out.mp4');
    await assembleVideo(baseInput({ images: ['a.jpg', 'b.jpg', 'gone.jpg'], totalDuration: 20 }));
    const call = buildFfmpegArgsMock.mock.calls[0];
    expect(call).toBeDefined();
    const params = call![0];
    expect(params.images).toEqual(['a.jpg', 'b.jpg']);
    expect(params.secondsPerImage).toBe(10); // 20 / 2 valid images
  });

  it('passes the voiceover path through when the file exists', async () => {
    onDisk('a.jpg', 'b.jpg', 'vo.mp3', 'out.mp4');
    await assembleVideo(baseInput());
    expect(buildFfmpegArgsMock.mock.calls[0]![0].voiceoverPath).toBe('vo.mp3');
  });

  it('passes voiceoverPath as null when the voiceover file is missing', async () => {
    onDisk('a.jpg', 'b.jpg', 'out.mp4'); // vo.mp3 absent
    await assembleVideo(baseInput({ voiceoverPath: 'vo.mp3' }));
    expect(buildFfmpegArgsMock.mock.calls[0]![0].voiceoverPath).toBeNull();
  });

  it('passes voiceoverPath as null when the caller supplies none', async () => {
    onDisk('a.jpg', 'b.jpg', 'out.mp4');
    await assembleVideo(baseInput({ voiceoverPath: null }));
    expect(buildFfmpegArgsMock.mock.calls[0]![0].voiceoverPath).toBeNull();
  });

  it('runs the video build then the thumbnail build and returns true on success', async () => {
    onDisk('a.jpg', 'b.jpg', 'vo.mp3', 'out.mp4');
    const ok = await assembleVideo(baseInput());
    expect(ok).toBe(true);
    expect(execFileMock).toHaveBeenCalledTimes(2);
    expect(execFileMock.mock.calls[0]![1]).toEqual(VIDEO_ARGS);
    expect(execFileMock.mock.calls[1]![1]).toEqual(THUMB_ARGS);
    expect(buildThumbnailArgsMock).toHaveBeenCalledWith('out.mp4', 'thumb.jpg');
  });

  it('returns false and skips the thumbnail when the video ffmpeg call fails', async () => {
    onDisk('a.jpg', 'b.jpg', 'vo.mp3', 'out.mp4');
    execFileMock.mockImplementation(execFileImpl(new Error('ffmpeg boom')));
    const ok = await assembleVideo(baseInput());
    expect(ok).toBe(false);
    expect(execFileMock).toHaveBeenCalledTimes(1); // never reached thumbnail
    expect(buildThumbnailArgsMock).not.toHaveBeenCalled();
  });

  it('returns false when ffmpeg succeeds but the output file was never created', async () => {
    onDisk('a.jpg', 'b.jpg', 'vo.mp3'); // out.mp4 absent
    const ok = await assembleVideo(baseInput());
    expect(ok).toBe(false);
    expect(buildThumbnailArgsMock).not.toHaveBeenCalled();
  });

  it('returns false when the output file exists but is zero bytes', async () => {
    onDisk('a.jpg', 'b.jpg', 'vo.mp3', 'out.mp4');
    statSyncMock.mockReturnValue({ size: 0 });
    const ok = await assembleVideo(baseInput());
    expect(ok).toBe(false);
    expect(buildThumbnailArgsMock).not.toHaveBeenCalled();
  });

  it('still returns true when only the (non-critical) thumbnail build fails', async () => {
    onDisk('a.jpg', 'b.jpg', 'vo.mp3', 'out.mp4');
    execFileMock
      .mockImplementationOnce(execFileImpl(null)) // video ok
      .mockImplementationOnce(execFileImpl(new Error('thumb boom'))); // thumbnail fails
    const ok = await assembleVideo(baseInput());
    expect(ok).toBe(true);
    expect(execFileMock).toHaveBeenCalledTimes(2);
  });
});

describe('checkFfmpeg', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('resolves true when `ffmpeg -version` exits cleanly', async () => {
    execFileMock.mockImplementation(execFileImpl(null));
    await expect(checkFfmpeg()).resolves.toBe(true);
    expect(execFileMock.mock.calls[0]![1]).toEqual(['-version']);
  });

  it('resolves false when ffmpeg is not installed', async () => {
    execFileMock.mockImplementation(execFileImpl(new Error('ENOENT')));
    await expect(checkFfmpeg()).resolves.toBe(false);
  });
});
