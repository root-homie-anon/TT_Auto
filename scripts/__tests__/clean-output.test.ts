import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// ---------------------------------------------------------------------------
// The first test file for `scripts/clean-output.ts`.
//
// It was untestable rather than untested, and more sharply so than the four
// scripts before it: the module called `main()` at import time, so importing it
// to reach the sweep would stat the real `output/` tree and — absent
// `--dry-run` — **delete the developer's dated output folders.** The only way to
// reach the code was to run it for real. The entry point is now guarded.
//
// The *decision* was already covered: `content-manager/output-retention.ts` is
// pure and has its own suite. What nothing could reach is the half that decides
// whether anything is DELETED — the missing-directory bail, the
// directories-only filter, and the `--dry-run` flag actually suppressing
// `rmSync`. A dry-run that deletes is the one failure mode of this script that
// cannot be undone, and nothing was checking it.
//
// Boundary mocks only: fs and config. `output-retention.ts` stays REAL, so the
// sweep runs against the genuine retention table rather than a restatement of
// it — a mocked `staleOutputDirs` would let this file agree with itself about
// which folders are stale.
// ---------------------------------------------------------------------------

const {
  mockExistsSync,
  mockReaddirSync,
  mockStatSync,
  mockRmSync,
  mockLoadConfig,
  mockGetProjectRoot,
} = vi.hoisted(() => ({
  mockExistsSync: vi.fn(),
  mockReaddirSync: vi.fn(),
  mockStatSync: vi.fn(),
  mockRmSync: vi.fn(),
  mockLoadConfig: vi.fn(),
  mockGetProjectRoot: vi.fn(),
}));

vi.mock('fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('fs')>();
  return {
    ...actual,
    existsSync: mockExistsSync,
    readdirSync: mockReaddirSync,
    statSync: mockStatSync,
    rmSync: mockRmSync,
  };
});

vi.mock('../../src/shared/config.js', () => ({
  loadConfig: mockLoadConfig,
  getProjectRoot: mockGetProjectRoot,
}));

/** Every name is a directory unless `files` says otherwise. */
function arrangeTree(names: string[], files: string[] = []): void {
  mockExistsSync.mockReturnValue(true);
  mockReaddirSync.mockReturnValue(names);
  mockStatSync.mockImplementation((p: string) => ({
    isDirectory: () => !files.some((f) => String(p).endsWith(f)),
  }));
}

function deletedPaths(): string[] {
  return mockRmSync.mock.calls.map((call) => String(call[0]));
}

let argv: string[];
let logSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  vi.clearAllMocks();
  argv = process.argv;
  logSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined);
  mockGetProjectRoot.mockReturnValue('/proj');
  mockLoadConfig.mockReturnValue({ content: { outputRetentionDays: 30 } });
});

afterEach(() => {
  process.argv = argv;
  logSpy.mockRestore();
});

async function runMain(flags: string[] = []): Promise<void> {
  process.argv = ['node', '/somewhere/else/not-the-entry.js', ...flags];
  const mod = await import('../clean-output.js');
  mod.main();
}

describe('clean-output entry point', () => {
  it('does not sweep on import, because importing must not delete anything', async () => {
    process.argv = ['node', '/somewhere/else/not-the-entry.js'];
    arrangeTree(['2020-01-01']);

    await import('../clean-output.js');

    expect(mockRmSync).not.toHaveBeenCalled();
  });
});

describe('clean-output sweep', () => {
  it('bails when there is no output directory', async () => {
    mockExistsSync.mockReturnValue(false);

    await runMain();

    expect(mockReaddirSync).not.toHaveBeenCalled();
  });

  it('deletes a dated folder older than the retention window', async () => {
    arrangeTree(['2020-01-01']);

    await runMain();

    expect(deletedPaths()).toEqual(['/proj/output/2020-01-01']);
  });

  it('never deletes the non-dated ready folder', async () => {
    arrangeTree(['ready', '2020-01-01']);

    await runMain();

    expect(deletedPaths()).not.toContain('/proj/output/ready');
  });

  it('deletes nothing when every dated folder is inside the window', async () => {
    const today = new Date().toISOString().slice(0, 10);
    arrangeTree([today]);

    await runMain();

    expect(mockRmSync).not.toHaveBeenCalled();
  });

  it('removes the folder recursively rather than failing on a non-empty one', async () => {
    arrangeTree(['2020-01-01']);

    await runMain();

    expect(mockRmSync).toHaveBeenCalledWith('/proj/output/2020-01-01', {
      recursive: true,
      force: true,
    });
  });

  // The discriminating case for the `isDirectory()` filter, and the first draft of this test
  // got it wrong: a file named `2020-01-02.txt` is rejected by `staleOutputDirs` on the date
  // pattern alone, so dropping the filter entirely still left that test green. Only a file
  // named exactly like a stale date reaches the filter as the one thing standing between it
  // and `rmSync` — so that is what this arranges.
  it('ignores a plain file whose name looks exactly like a stale dated folder', async () => {
    arrangeTree(['2020-01-01', '2019-01-01'], ['2019-01-01']);

    await runMain();

    expect(deletedPaths()).toEqual(['/proj/output/2020-01-01']);
  });
});

describe('clean-output --dry-run', () => {
  it('deletes nothing, which is the one failure here that cannot be undone', async () => {
    arrangeTree(['2020-01-01', '2019-06-06']);

    await runMain(['--dry-run']);

    expect(mockRmSync).not.toHaveBeenCalled();
  });

  it('still names every folder it would have deleted', async () => {
    arrangeTree(['2020-01-01']);

    await runMain(['--dry-run']);

    expect(logSpy.mock.calls.flat().join('\n')).toContain('output/2020-01-01');
  });
});

describe('clean-output retention window', () => {
  it('falls back to the default when the configured value is not a number', async () => {
    mockLoadConfig.mockReturnValue({ content: { outputRetentionDays: 'thirty' } });
    const { resolveRetentionDays } = await import('../clean-output.js');

    expect(resolveRetentionDays()).toBe(30);
  });

  it('falls back to the default when the configured value is negative', async () => {
    mockLoadConfig.mockReturnValue({ content: { outputRetentionDays: -1 } });
    const { resolveRetentionDays } = await import('../clean-output.js');

    expect(resolveRetentionDays()).toBe(30);
  });

  it('honours a configured zero rather than treating it as absent', async () => {
    mockLoadConfig.mockReturnValue({ content: { outputRetentionDays: 0 } });
    const { resolveRetentionDays } = await import('../clean-output.js');

    expect(resolveRetentionDays()).toBe(0);
  });

  it('falls back to the default when content config is absent entirely', async () => {
    mockLoadConfig.mockReturnValue({});
    const { resolveRetentionDays } = await import('../clean-output.js');

    expect(resolveRetentionDays()).toBe(30);
  });
});
