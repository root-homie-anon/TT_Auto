import { describe, expect, it } from 'vitest';
import { run } from '../src/proc/run.js';

const node = process.execPath;
// A child that starts a grandchild and prints its pid, then both sleep.
const spawnsGrandchild = `
  const { spawn } = require('node:child_process');
  const g = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)'], { stdio: 'ignore' });
  console.log(g.pid);
  setTimeout(() => {}, 30000);
`;

const isAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

describe('run', () => {
  it('rejects with a timeout error when the process overruns', async () => {
    await expect(
      run(node, ['-e', 'setTimeout(() => {}, 30000)'], { timeoutMs: 300 }),
    ).rejects.toThrow(/timed out/);
  });

  it('kills grandchildren on timeout', async () => {
    let grandchild = 0;
    await run(node, ['-e', spawnsGrandchild], {
      timeoutMs: 1000,
      onLine: (_s, line) => {
        grandchild = Number(line);
      },
    }).catch(() => undefined);
    await new Promise((r) => setTimeout(r, 200));
    expect(isAlive(grandchild)).toBe(false);
  });
});
