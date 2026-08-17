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

import {
  assembleVideo,
  checkFfmpeg,
  classifyFfmpegError,
  type AssemblyInput,
} from '../assembler.js';

/** `execFile` error shapes, as Node actually decorates them. */
function enoent(): Error {
  return Object.assign(new Error('spawn ffmpeg ENOENT'), { code: 'ENOENT' });
}

/** What execFile produces when its own `timeout` option kills the child. */
function timedOut(): Error {
  return Object.assign(new Error('ffmpeg killed'), { killed: true, signal: 'SIGTERM' });
}

function exitedNonZero(): Error {
  return Object.assign(new Error('ffmpeg exited 1'), { code: 1, killed: false });
}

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

  it('reports no-images and never spawns ffmpeg when no images are provided', async () => {
    onDisk();
    const outcome = await assembleVideo(baseInput({ images: [] }));
    expect(outcome.ok).toBe(false);
    expect(execFileMock).not.toHaveBeenCalled();
  });

  it('reports images-missing and never spawns ffmpeg when none exist on disk', async () => {
    onDisk(); // nothing present
    const outcome = await assembleVideo(baseInput({ images: ['x.jpg', 'y.jpg'] }));
    expect(outcome.ok).toBe(false);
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

  it('runs the video build then the thumbnail build and reports ok on success', async () => {
    onDisk('a.jpg', 'b.jpg', 'vo.mp3', 'out.mp4');
    const outcome = await assembleVideo(baseInput());
    expect(outcome.ok).toBe(true);
    expect(execFileMock).toHaveBeenCalledTimes(2);
    expect(execFileMock.mock.calls[0]![1]).toEqual(VIDEO_ARGS);
    expect(execFileMock.mock.calls[1]![1]).toEqual(THUMB_ARGS);
    expect(buildThumbnailArgsMock).toHaveBeenCalledWith('out.mp4', 'thumb.jpg');
  });

  it('reports ffmpeg-failed and skips the thumbnail when the video ffmpeg call fails', async () => {
    onDisk('a.jpg', 'b.jpg', 'vo.mp3', 'out.mp4');
    execFileMock.mockImplementation(execFileImpl(new Error('ffmpeg boom')));
    const outcome = await assembleVideo(baseInput());
    expect(outcome.ok).toBe(false);
    expect(execFileMock).toHaveBeenCalledTimes(1); // never reached thumbnail
    expect(buildThumbnailArgsMock).not.toHaveBeenCalled();
  });

  it('reports output-missing when ffmpeg succeeds but no file was created', async () => {
    onDisk('a.jpg', 'b.jpg', 'vo.mp3'); // out.mp4 absent
    const outcome = await assembleVideo(baseInput());
    expect(outcome.ok).toBe(false);
    expect(buildThumbnailArgsMock).not.toHaveBeenCalled();
  });

  it('reports output-empty when the output file exists but is zero bytes', async () => {
    onDisk('a.jpg', 'b.jpg', 'vo.mp3', 'out.mp4');
    statSyncMock.mockReturnValue({ size: 0 });
    const outcome = await assembleVideo(baseInput());
    expect(outcome.ok).toBe(false);
    expect(buildThumbnailArgsMock).not.toHaveBeenCalled();
  });

  it('still returns true when only the (non-critical) thumbnail build fails', async () => {
    onDisk('a.jpg', 'b.jpg', 'vo.mp3', 'out.mp4');
    execFileMock
      .mockImplementationOnce(execFileImpl(null)) // video ok
      .mockImplementationOnce(execFileImpl(new Error('thumb boom'))); // thumbnail fails
    const outcome = await assembleVideo(baseInput());
    expect(outcome.ok).toBe(true);
    expect(execFileMock).toHaveBeenCalledTimes(2);
  });
});

/**
 * The reason each failure carries. These are what `slideshow-generator` maps
 * to a `VideoFailure`, so getting one wrong sends a product down (or past) the
 * fallback path it should not have taken.
 */
describe('assembleVideo failure reasons', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    buildFfmpegArgsMock.mockReturnValue(VIDEO_ARGS);
    buildThumbnailArgsMock.mockReturnValue(THUMB_ARGS);
    statSyncMock.mockReturnValue({ size: 1024 });
    execFileMock.mockImplementation(execFileImpl(null));
  });

  it('reports no-images for an empty image list', async () => {
    onDisk();
    await expect(assembleVideo(baseInput({ images: [] }))).resolves.toEqual({
      ok: false,
      reason: 'no-images',
    });
  });

  it('reports images-missing when every image is off disk', async () => {
    onDisk();
    await expect(assembleVideo(baseInput({ images: ['x.jpg'] }))).resolves.toEqual({
      ok: false,
      reason: 'images-missing',
    });
  });

  it('reports ffmpeg-missing when the binary is not on PATH', async () => {
    onDisk('a.jpg', 'b.jpg', 'vo.mp3', 'out.mp4');
    execFileMock.mockImplementation(execFileImpl(enoent()));
    await expect(assembleVideo(baseInput())).resolves.toEqual({
      ok: false,
      reason: 'ffmpeg-missing',
    });
  });

  it('reports ffmpeg-timeout when execFile kills the child', async () => {
    onDisk('a.jpg', 'b.jpg', 'vo.mp3', 'out.mp4');
    execFileMock.mockImplementation(execFileImpl(timedOut()));
    await expect(assembleVideo(baseInput())).resolves.toEqual({
      ok: false,
      reason: 'ffmpeg-timeout',
    });
  });

  it('reports ffmpeg-failed on a non-zero exit', async () => {
    onDisk('a.jpg', 'b.jpg', 'vo.mp3', 'out.mp4');
    execFileMock.mockImplementation(execFileImpl(exitedNonZero()));
    await expect(assembleVideo(baseInput())).resolves.toEqual({
      ok: false,
      reason: 'ffmpeg-failed',
    });
  });

  it('reports output-missing when ffmpeg exits clean but writes nothing', async () => {
    onDisk('a.jpg', 'b.jpg', 'vo.mp3');
    await expect(assembleVideo(baseInput())).resolves.toEqual({
      ok: false,
      reason: 'output-missing',
    });
  });

  it('reports output-empty when the written file is zero bytes', async () => {
    onDisk('a.jpg', 'b.jpg', 'vo.mp3', 'out.mp4');
    statSyncMock.mockReturnValue({ size: 0 });
    await expect(assembleVideo(baseInput())).resolves.toEqual({
      ok: false,
      reason: 'output-empty',
    });
  });

  it('does not let a failed thumbnail downgrade a good video', async () => {
    onDisk('a.jpg', 'b.jpg', 'vo.mp3', 'out.mp4');
    execFileMock
      .mockImplementationOnce(execFileImpl(null))
      .mockImplementationOnce(execFileImpl(timedOut()));
    await expect(assembleVideo(baseInput())).resolves.toEqual({ ok: true });
  });
});

describe('classifyFfmpegError', () => {
  it('reads a missing binary from the ENOENT code', () => {
    expect(classifyFfmpegError(enoent())).toBe('ffmpeg-missing');
  });

  it('reads a timeout from the killed flag', () => {
    expect(classifyFfmpegError(timedOut())).toBe('ffmpeg-timeout');
  });

  it('reads a non-zero exit as a plain failure', () => {
    expect(classifyFfmpegError(exitedNonZero())).toBe('ffmpeg-failed');
  });

  it('treats a bare error with no code or signal as a plain failure', () => {
    expect(classifyFfmpegError(new Error('boom'))).toBe('ffmpeg-failed');
  });

  it('prefers ENOENT over the killed flag when a spawn failure carries both', () => {
    const both = Object.assign(new Error('spawn ffmpeg ENOENT'), {
      code: 'ENOENT',
      killed: true,
    });
    expect(classifyFfmpegError(both)).toBe('ffmpeg-missing');
  });

  it('does not read killed=false as a timeout', () => {
    const notKilled = Object.assign(new Error('exit 1'), { code: 1, killed: false });
    expect(classifyFfmpegError(notKilled)).toBe('ffmpeg-failed');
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
