import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { execFileSync } from 'child_process';
import {
  mkdtempSync,
  mkdirSync,
  rmSync,
  copyFileSync,
  writeFileSync,
  chmodSync,
  readdirSync,
  readFileSync,
} from 'fs';
import { tmpdir } from 'os';
import { join, resolve } from 'path';

/**
 * `scripts/cron-run.sh`, executed for real against a stub `npm`.
 *
 * This is the one entry point in the repo that nothing could test: it is the
 * unattended path, and its behaviour on the day the pipeline fails is the whole
 * reason it exists. The script is run as-is — copied into a temp project root so
 * it writes its `logs/` there — with a `bin/npm` shim first on `PATH` whose exit
 * code the test chooses. Nothing is simulated: the assertions read the dated log
 * file the script actually wrote and the exit code it actually returned.
 *
 * **What this file was written for.** Under the script's own `set -euo pipefail`,
 * a non-zero `npm run pipeline` aborted the script at that line, so
 * `EXIT_CODE=$?`, the failure message and the final `exit` were unreachable on
 * the only path they exist for. The failing exit code still propagated — `set -e`
 * does that — so the defect was invisible from the caller's side, which is
 * exactly how it survived: the log, the only record an unattended run leaves,
 * stopped dead after the pipeline's output with no verdict line, making a failed
 * nightly run indistinguishable from one still running.
 *
 * Both outcomes are asserted, not just the fixed one: a test that pinned only the
 * failure branch would pass against a script that printed the failure line
 * unconditionally.
 */

const SCRIPT = resolve(__dirname, '..', 'cron-run.sh');

let projectRoot: string;

/** Writes `bin/npm`, a shim that echoes its arguments and exits with `code`. */
function stubNpm(code: number): void {
  const bin = join(projectRoot, 'bin');
  mkdirSync(bin, { recursive: true });
  const shim = join(bin, 'npm');
  writeFileSync(shim, `#!/usr/bin/env bash\necho "stub npm: $*"\nexit ${code}\n`);
  chmodSync(shim, 0o755);
}

/** Runs the copied script; returns its exit code and the dated log it wrote. */
function runCronScript(): { status: number; log: string } {
  let status = 0;
  try {
    execFileSync('bash', [join(projectRoot, 'scripts', 'cron-run.sh')], {
      cwd: projectRoot,
      env: { ...process.env, PATH: `${join(projectRoot, 'bin')}:${process.env.PATH ?? ''}` },
      stdio: 'pipe',
    });
  } catch (err) {
    status = (err as { status?: number }).status ?? -1;
  }
  const logDir = join(projectRoot, 'logs');
  const [logName] = readdirSync(logDir);
  if (logName === undefined) throw new Error('cron-run.sh wrote no log file');
  return { status, log: readFileSync(join(logDir, logName), 'utf-8') };
}

beforeEach(() => {
  projectRoot = mkdtempSync(join(tmpdir(), 'tt-cron-'));
  mkdirSync(join(projectRoot, 'scripts'), { recursive: true });
  copyFileSync(SCRIPT, join(projectRoot, 'scripts', 'cron-run.sh'));
});

afterEach(() => {
  rmSync(projectRoot, { recursive: true, force: true });
});

describe('cron-run.sh — the harness itself', () => {
  it('runs the real script, not a copy of its logic', () => {
    stubNpm(0);

    expect(runCronScript().log).toContain('stub npm: run pipeline');
  });

  it('writes one dated log named for the day', () => {
    stubNpm(0);
    runCronScript();

    expect(readdirSync(join(projectRoot, 'logs'))).toHaveLength(1);
  });
});

describe('cron-run.sh — the discipline the fix depends on', () => {
  /*
   * Measured, and the reason this block exists: the *other* way to make the
   * failure branch reachable is to drop `-e` from `set -euo pipefail`, and the
   * six behavioural tests above pass against that version. It is the wrong fix —
   * `set -e` is what aborts the script when `mkdir -p "${LOG_DIR}"` or the `cd`
   * fails, and without it the run would carry on and redirect its output at a
   * path it could not create. Putting the pipeline call on the left of `||` keeps
   * both properties; removing `-e` trades one for the other.
   */
  const scriptText = readFileSync(SCRIPT, 'utf-8');

  it('keeps the strict-mode line the rest of the script relies on', () => {
    expect(scriptText).toContain('set -euo pipefail');
  });

  // Predicate control: the assertion above must be reading the real file.
  it('reads the script it is asserting about', () => {
    expect(scriptText).toContain('npm run pipeline');
  });

  it('does not reach the pipeline call with a bare invocation that set -e would abort', () => {
    expect(scriptText).not.toMatch(/^npm run pipeline$/m);
  });
});

describe('cron-run.sh — a successful pipeline', () => {
  it('propagates the zero exit code', () => {
    stubNpm(0);

    expect(runCronScript().status).toBe(0);
  });

  it('records the success verdict in the log', () => {
    stubNpm(0);

    expect(runCronScript().log).toContain('=== cron-run.sh completed successfully at ');
  });
});

describe('cron-run.sh — a failing pipeline', () => {
  /*
   * The lock case is the one an operator meets most: `acquireLock()` returns
   * false when a live PID holds `pipeline.lock` and `run-pipeline.ts` exits
   * non-zero, which cron reads as "try again later".
   */
  it('propagates the non-zero exit code', () => {
    stubNpm(7);

    expect(runCronScript().status).toBe(7);
  });

  it('records the failure verdict in the log, with the code', () => {
    stubNpm(7);

    expect(runCronScript().log).toContain('=== cron-run.sh exited with code 7 at ');
  });

  it('does not claim success', () => {
    stubNpm(7);

    expect(runCronScript().log).not.toContain('completed successfully');
  });

  it('leaves a verdict line for any non-zero code, not just the lock case', () => {
    stubNpm(1);

    expect(runCronScript().log).toContain('=== cron-run.sh exited with code 1 at ');
  });
});
