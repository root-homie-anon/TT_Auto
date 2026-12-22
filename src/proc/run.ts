import { spawn, spawnSync, type ChildProcess } from 'node:child_process';

// The only place child processes are spawned. Argument arrays only (shell: false), executables
// from config, and tree-kill on timeout/abort: a plain child.kill() leaves grandchildren running
// and, on Windows, holding file locks.

export class ProcError extends Error {
  override name = 'ProcError';
  constructor(
    message: string,
    readonly exe: string,
    readonly result?: RunResult,
  ) {
    super(message);
  }
}

export interface RunOptions {
  cwd?: string;
  /** Merged over process.env. */
  env?: Record<string, string>;
  timeoutMs?: number;
  signal?: AbortSignal;
  /** Return the result instead of throwing on a non-zero exit. */
  allowNonZero?: boolean;
  /** Called for each complete output line as it arrives (progress parsing). */
  onLine?: (stream: 'stdout' | 'stderr', line: string) => void;
  /** Keep only the last N bytes of each stream (long chatty processes). Default: everything. */
  maxBufferBytes?: number;
}

export interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
  durationMs: number;
}

const live = new Set<ChildProcess>();

/**
 * Secrets loaded from .env. They are NOT inherited by child processes (ffmpeg never needs an API
 * key); a caller that needs one passes it explicitly in `opts.env`. Add each new vendor key here.
 */
export const SECRET_ENV_KEYS = ['ANTHROPIC_API_KEY'] as const;

/** Opt-outs for tools that phone home by default; applied to every child process. */
export const NO_TELEMETRY_ENV: Record<string, string> = {
  DO_NOT_TRACK: '1',
  CHECKPOINT_DISABLE: '1', // Prisma CLI
};

/** process.env minus secrets, plus telemetry opt-outs, plus what the caller passes explicitly. */
export function childEnv(extra?: Record<string, string>): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, ...NO_TELEMETRY_ENV };
  for (const k of SECRET_ENV_KEYS) delete env[k];
  return { ...env, ...extra };
}

const IS_WINDOWS = process.platform === 'win32';

export function killTree(pid: number): void {
  if (IS_WINDOWS) {
    // /T kills the whole tree, /F forces. Exit code 128 = already gone; ignore.
    spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], {
      windowsHide: true,
      stdio: 'ignore',
    });
    return;
  }
  // POSIX children are spawned detached, so each leads its own process group: kill the group.
  try {
    process.kill(-pid, 'SIGKILL');
  } catch {
    // already gone
  }
}

/** Kill every child this process started. Called on shutdown. */
export function killAllChildren(): void {
  for (const child of live) {
    if (child.pid !== undefined) killTree(child.pid);
  }
  live.clear();
}

export function run(
  exe: string,
  args: readonly string[],
  opts: RunOptions = {},
): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    if (opts.signal?.aborted) {
      reject(new ProcError(`aborted before start: ${exe}`, exe));
      return;
    }
    const started = Date.now();
    const child = spawn(exe, args, {
      cwd: opts.cwd,
      env: childEnv(opts.env),
      shell: false,
      windowsHide: true,
      detached: !IS_WINDOWS,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    live.add(child);

    const out: Buffer[] = [];
    const err: Buffer[] = [];
    const sizes = { stdout: 0, stderr: 0 };
    const partial = { stdout: '', stderr: '' };
    const cap = opts.maxBufferBytes ?? Infinity;
    const collect =
      (stream: 'stdout' | 'stderr', store: Buffer[]) =>
      (b: Buffer): void => {
        store.push(b);
        sizes[stream] += b.length;
        while (sizes[stream] > cap && store.length > 1)
          sizes[stream] -= (store.shift() as Buffer).length;
        if (opts.onLine) {
          const text = partial[stream] + b.toString('utf8');
          const lines = text.split(/\r?\n|\r/);
          partial[stream] = lines.pop() ?? '';
          for (const line of lines) if (line) opts.onLine(stream, line);
        }
      };
    child.stdout.on('data', collect('stdout', out));
    child.stderr.on('data', collect('stderr', err));

    let killedFor: 'timeout' | 'abort' | null = null;
    const kill = (why: 'timeout' | 'abort'): void => {
      killedFor = why;
      if (child.pid !== undefined) killTree(child.pid);
    };
    const timer =
      opts.timeoutMs !== undefined ? setTimeout(() => kill('timeout'), opts.timeoutMs) : undefined;
    const onAbort = (): void => kill('abort');
    opts.signal?.addEventListener('abort', onAbort, { once: true });

    const cleanup = (): void => {
      live.delete(child);
      if (timer) clearTimeout(timer);
      opts.signal?.removeEventListener('abort', onAbort);
    };

    child.on('error', (e) => {
      cleanup();
      reject(new ProcError(`failed to start ${exe}: ${e.message}`, exe));
    });

    child.on('close', (code) => {
      cleanup();
      const result: RunResult = {
        code: code ?? -1,
        stdout: Buffer.concat(out).toString('utf8'),
        stderr: Buffer.concat(err).toString('utf8'),
        durationMs: Date.now() - started,
      };
      if (killedFor === 'timeout') {
        reject(new ProcError(`${exe} timed out after ${opts.timeoutMs}ms`, exe, result));
      } else if (killedFor === 'abort') {
        reject(new ProcError(`${exe} aborted`, exe, result));
      } else if (result.code !== 0 && !opts.allowNonZero) {
        const tail = result.stderr.trim().split(/\r?\n/).slice(-5).join('\n');
        reject(new ProcError(`${exe} exited ${result.code}: ${tail}`, exe, result));
      } else {
        resolve(result);
      }
    });
  });
}
