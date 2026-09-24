import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// ---------------------------------------------------------------------------
// Hoisted mocks — must be declared before any imports that trigger the module
// ---------------------------------------------------------------------------
const { mockReadFileSync, mockWriteFileSync, mockExistsSync, mockUnlinkSync } = vi.hoisted(
  () => ({
    mockReadFileSync: vi.fn(),
    mockWriteFileSync: vi.fn(),
    mockExistsSync: vi.fn(),
    mockUnlinkSync: vi.fn(),
  }),
);

const { mockAppendError } = vi.hoisted(() => ({ mockAppendError: vi.fn() }));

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

vi.mock('../state.js', () => ({ appendError: mockAppendError }));

import { acquireLock } from '../lock.js';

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

/** The error Node raises when `flag: 'wx'` hits an existing file. */
function eexist(): NodeJS.ErrnoException {
  const err = new Error("EEXIST: file already exists, open '/tmp/tt-auto-lock-test/state/.lock'");
  (err as NodeJS.ErrnoException).code = 'EEXIST';
  return err;
}

function killDead(): void {
  vi.spyOn(process, 'kill').mockImplementation(() => {
    const err = new Error('ESRCH');
    (err as NodeJS.ErrnoException).code = 'ESRCH';
    throw err;
  });
}

/** The options object the exclusive create must pass. */
const EXCLUSIVE = { encoding: 'utf-8', flag: 'wx' };

beforeEach(() => {
  vi.clearAllMocks();
  mockWriteFileSync.mockImplementation(() => undefined);
  mockUnlinkSync.mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
});

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('acquireLock — two runs starting at the same moment', () => {
  // existsSync says "free", but that answer is already stale by the time the
  // write happens. Without an exclusive create both runs wrote their own lock
  // and both believed they held it, which is the one thing a lock must prevent.

  it('creates the lock exclusively rather than overwriting whatever is there', () => {
    mockExistsSync.mockReturnValue(false);

    acquireLock('pipeline');

    expect(mockWriteFileSync).toHaveBeenCalledWith(
      expect.any(String),
      expect.stringContaining('pipeline'),
      EXCLUSIVE,
    );
  });

  it('reports failure when the other run created the lock first', () => {
    mockExistsSync.mockReturnValue(false);
    mockWriteFileSync.mockImplementation(() => {
      throw eexist();
    });

    expect(acquireLock('retry')).toBe(false);
  });

  it('succeeds when it wins the race', () => {
    mockExistsSync.mockReturnValue(false);

    expect(acquireLock('pipeline')).toBe(true);
  });

  it('does not swallow a write failure that is not a lost race', () => {
    mockExistsSync.mockReturnValue(false);
    const denied = new Error('EACCES: permission denied');
    (denied as NodeJS.ErrnoException).code = 'EACCES';
    mockWriteFileSync.mockImplementation(() => {
      throw denied;
    });

    expect(() => acquireLock('pipeline')).toThrow('EACCES');
  });
});

describe('acquireLock — reclaiming a stale lock', () => {
  beforeEach(() => {
    mockExistsSync.mockReturnValue(true);
    mockReadFileSync.mockReturnValue(makeLockContent(DEAD_PID, 'pipeline', 130));
    killDead();
  });

  it('removes the stale file before creating its own', () => {
    acquireLock('pipeline');

    expect(mockUnlinkSync).toHaveBeenCalled();
  });

  it('still creates exclusively, so a third run cannot take it at the same instant', () => {
    acquireLock('pipeline');

    expect(mockWriteFileSync).toHaveBeenCalledWith(
      expect.any(String),
      expect.any(String),
      EXCLUSIVE,
    );
  });

  it('blocks when another run claimed the freed lock first', () => {
    mockWriteFileSync.mockImplementation(() => {
      throw eexist();
    });

    expect(acquireLock('pipeline')).toBe(false);
  });

  it('survives the stale file being removed by another run first', () => {
    mockUnlinkSync.mockImplementation(() => {
      const err = new Error('ENOENT: no such file or directory');
      (err as NodeJS.ErrnoException).code = 'ENOENT';
      throw err;
    });

    expect(acquireLock('pipeline')).toBe(true);
  });
});

describe('acquireLock — a lock file that names no owner', () => {
  // A run killed between creating the file and writing to it leaves a lock with
  // an unparseable pid line. It cannot identify a holder, so it is not a lock.
  beforeEach(() => {
    mockExistsSync.mockReturnValue(true);
    mockReadFileSync.mockReturnValue('\n\n');
  });

  it('clears the unusable file', () => {
    acquireLock('pipeline');

    expect(mockUnlinkSync).toHaveBeenCalled();
  });

  it('takes the lock', () => {
    expect(acquireLock('pipeline')).toBe(true);
  });

  it('does not blame a dead process in the error log for a file it could not read', () => {
    acquireLock('pipeline');

    expect(mockAppendError).not.toHaveBeenCalled();
  });

  it('still yields to a run that created a real lock in the same instant', () => {
    mockWriteFileSync.mockImplementation(() => {
      throw eexist();
    });

    expect(acquireLock('pipeline')).toBe(false);
  });
});

describe('acquireLock — a live holder is never disturbed', () => {
  // The guard that matters most: no unlink, no write, no matter how old.
  beforeEach(() => {
    mockExistsSync.mockReturnValue(true);
    mockReadFileSync.mockReturnValue(makeLockContent(process.pid, 'pipeline', 9_999));
    vi.spyOn(process, 'kill').mockImplementation(() => true);
  });

  it('does not remove the lock file', () => {
    acquireLock('pipeline');

    expect(mockUnlinkSync).not.toHaveBeenCalled();
  });

  it('does not write a lock file', () => {
    acquireLock('pipeline');

    expect(mockWriteFileSync).not.toHaveBeenCalled();
  });
});
