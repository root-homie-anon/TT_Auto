import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// ---------------------------------------------------------------------------
// Hoisted mocks — must be declared before any imports that trigger the module
// ---------------------------------------------------------------------------
const {
  mockReadFileSync,
  mockWriteFileSync,
  mockExistsSync,
  mockUnlinkSync,
} = vi.hoisted(() => ({
  mockReadFileSync: vi.fn(),
  mockWriteFileSync: vi.fn(),
  mockExistsSync: vi.fn(),
  mockUnlinkSync: vi.fn(),
}));

const { mockAppendError } = vi.hoisted(() => ({
  mockAppendError: vi.fn(),
}));

vi.mock('fs', () => ({
  readFileSync: mockReadFileSync,
  writeFileSync: mockWriteFileSync,
  existsSync: mockExistsSync,
  unlinkSync: mockUnlinkSync,
}));

vi.mock('../config.js', () => ({
  getProjectRoot: () => '/tmp/tt-auto-lock-test',
  loadConfig: () => ({
    pipeline: {
      productsPerRun: 5,
      videoFormats: ['voiceover'],
      autoSelectFormat: true,
      maxRunMinutes: 60,
    },
  }),
}));

vi.mock('../state.js', () => ({
  appendError: mockAppendError,
}));

import { acquireLock, releaseLock, getLockInfo } from '../lock.js';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Build the 3-line lock file content. */
function makeLockContent(pid: number, label: string, ageMinutes: number): string {
  const since = new Date(Date.now() - ageMinutes * 60 * 1000).toISOString();
  return `${pid}\n${label}\n${since}`;
}

/** A PID that is guaranteed not to exist on this machine (fake dead process). */
const DEAD_PID = 9_999_999;

/** The current live process PID — guaranteed alive. */
const LIVE_PID = process.pid;

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('acquireLock — stale-lock detection', () => {
  beforeEach(() => {
    vi.spyOn(process, 'kill');
    mockWriteFileSync.mockClear();
    mockAppendError.mockClear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.clearAllMocks();
  });

  it('(a) fresh lock held by a live PID blocks acquisition', () => {
    // Lock is 5 minutes old — well within threshold — and PID is alive.
    mockExistsSync.mockReturnValue(true);
    mockReadFileSync.mockReturnValue(makeLockContent(LIVE_PID, 'pipeline', 5));

    // process.kill(pid, 0) succeeds for the current process (it is alive).
    vi.spyOn(process, 'kill').mockImplementation((_pid, _sig) => true);

    const result = acquireLock('test-caller');

    expect(result).toBe(false);
    expect(mockWriteFileSync).not.toHaveBeenCalled();
    expect(mockAppendError).not.toHaveBeenCalled();
  });

  it('(b) stale lock held by a dead PID past the age threshold is reclaimed', () => {
    // Lock is 130 minutes old. threshold = 60 * 2 = 120 minutes. Age > threshold → reclaim.
    mockExistsSync.mockReturnValue(true);
    mockReadFileSync.mockReturnValue(makeLockContent(DEAD_PID, 'pipeline', 130));

    // process.kill(DEAD_PID, 0) throws ESRCH — process does not exist.
    vi.spyOn(process, 'kill').mockImplementation((_pid, _sig) => {
      throw Object.assign(new Error('kill ESRCH'), { code: 'ESRCH' });
    });

    const result = acquireLock('test-caller');

    expect(result).toBe(true);
    expect(mockWriteFileSync).toHaveBeenCalledOnce();

    // The new lock content written to disk should use the current PID.
    const written: string = mockWriteFileSync.mock.calls[0]?.[1] as string;
    expect(written).toContain(`${process.pid}`);
    expect(written).toContain('test-caller');

    // An info-level error should be appended to errors.json.
    expect(mockAppendError).toHaveBeenCalledOnce();
    const errorArg = mockAppendError.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(errorArg.agent).toBe('lock');
    expect(errorArg.level).toBe('info');
    expect(typeof errorArg.message).toBe('string');
    expect(errorArg.message).toContain(`pid=${DEAD_PID}`);
  });

  it('(c) fresh lock held by a dead PID is still respected when age is below threshold', () => {
    // Lock is 10 minutes old. threshold = 120 minutes. Age < threshold → block.
    mockExistsSync.mockReturnValue(true);
    mockReadFileSync.mockReturnValue(makeLockContent(DEAD_PID, 'pipeline', 10));

    // process.kill(DEAD_PID, 0) throws — PID is dead.
    vi.spyOn(process, 'kill').mockImplementation((_pid, _sig) => {
      throw Object.assign(new Error('kill ESRCH'), { code: 'ESRCH' });
    });

    const result = acquireLock('test-caller');

    expect(result).toBe(false);
    expect(mockWriteFileSync).not.toHaveBeenCalled();
    // No error logged — this is a normal in-window block, not a stale reclaim.
    expect(mockAppendError).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// releaseLock / getLockInfo
//
// Both are called by every entry point — `scripts/run-pipeline.ts`,
// `scripts/run-retry.ts` and `scripts/run-video.ts` all acquire, report via
// getLockInfo when blocked, and release in their exit path — and neither had a
// test. The two failures being guarded against are the expensive ones for a
// single-instance guard: releasing a lock this process does not own (two
// pipelines then run concurrently against the same state files), and failing to
// release one it does (the next run is blocked for the whole stale threshold,
// which acquireLock computes as 2x maxRunMinutes).
// ---------------------------------------------------------------------------

const LOCK_PATH = '/tmp/tt-auto-lock-test/state/.lock';

describe('releaseLock — ownership', () => {
  beforeEach(() => {
    mockUnlinkSync.mockClear();
    mockReadFileSync.mockClear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.clearAllMocks();
  });

  it('removes the lock file when this process owns it', () => {
    mockExistsSync.mockReturnValue(true);
    mockReadFileSync.mockReturnValue(makeLockContent(LIVE_PID, 'pipeline', 5));

    releaseLock();

    expect(mockUnlinkSync).toHaveBeenCalledWith(LOCK_PATH);
  });

  it('leaves a lock held by another process in place', () => {
    // The guard that matters: without it, any exiting run deletes whatever lock
    // it finds, and the next start-up walks straight past a live pipeline.
    mockExistsSync.mockReturnValue(true);
    mockReadFileSync.mockReturnValue(makeLockContent(DEAD_PID, 'pipeline', 5));

    releaseLock();

    expect(mockUnlinkSync).not.toHaveBeenCalled();
  });

  it('does not read a lock file that is not there', () => {
    mockExistsSync.mockReturnValue(false);

    releaseLock();

    expect(mockReadFileSync).not.toHaveBeenCalled();
  });

  it('leaves a lock whose pid line is unparseable in place', () => {
    // NaN === process.pid is false, so the fail-safe direction is already the
    // one taken: a corrupt lock is respected rather than deleted. Pinned so a
    // later "tidy up the NaN case" cannot quietly invert it.
    mockExistsSync.mockReturnValue(true);
    mockReadFileSync.mockReturnValue('not-a-pid\npipeline\n2026-09-22T10:00:00.000Z');

    releaseLock();

    expect(mockUnlinkSync).not.toHaveBeenCalled();
  });
});

describe('getLockInfo — what a blocked run reports', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.clearAllMocks();
  });

  it('reports no lock when the file is absent', () => {
    mockExistsSync.mockReturnValue(false);

    expect(getLockInfo()).toBeNull();
  });

  it('reports the holder recorded in the file', () => {
    mockExistsSync.mockReturnValue(true);
    mockReadFileSync.mockReturnValue('4242\nretry\n2026-09-22T10:00:00.000Z');

    expect(getLockInfo()).toEqual({
      pid: 4242,
      label: 'retry',
      since: '2026-09-22T10:00:00.000Z',
    });
  });

  it('reports no lock when the pid line is unparseable', () => {
    mockExistsSync.mockReturnValue(true);
    mockReadFileSync.mockReturnValue('corrupt\npipeline\n2026-09-22T10:00:00.000Z');

    expect(getLockInfo()).toBeNull();
  });

  it('reports empty label and timestamp for a truncated lock file', () => {
    // A run killed between open and write leaves a one-line file. Every entry
    // point interpolates these two fields into the message it prints, so
    // throwing here would replace "blocked by pid N" with a stack trace.
    mockExistsSync.mockReturnValue(true);
    mockReadFileSync.mockReturnValue('4242');

    expect(getLockInfo()).toEqual({ pid: 4242, label: '', since: '' });
  });
});
