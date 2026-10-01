import { readdirSync, rmSync, statSync, existsSync } from 'fs';
import { resolve } from 'path';
import { fileURLToPath } from 'url';
import { loadConfig, getProjectRoot } from '../src/shared/config.js';
import {
  DEFAULT_OUTPUT_RETENTION_DAYS,
  staleOutputDirs,
} from '../src/content-manager/output-retention.js';

/**
 * TD1 output sweep — deletes dated `output/<YYYY-MM-DD>/` folders older than
 * `content.outputRetentionDays` (default 30). Thin fs shell over the pure,
 * tested `staleOutputDirs` decision; the non-dated `output/ready/` working
 * folder is never a candidate. Pass `--dry-run` to print without deleting.
 */
export function resolveRetentionDays(): number {
  const configured = loadConfig().content?.outputRetentionDays;
  return typeof configured === 'number' &&
    Number.isFinite(configured) &&
    configured >= 0
    ? configured
    : DEFAULT_OUTPUT_RETENTION_DAYS;
}

export function main(): void {
  const dryRun = process.argv.includes('--dry-run');
  const retentionDays = resolveRetentionDays();
  const outputDir = resolve(getProjectRoot(), 'output');

  if (!existsSync(outputDir)) {
    console.log(`No output/ directory at ${outputDir} — nothing to clean.`);
    return;
  }

  const dirs = readdirSync(outputDir).filter((name) =>
    statSync(resolve(outputDir, name)).isDirectory(),
  );
  const stale = staleOutputDirs(dirs, new Date(), retentionDays);

  if (stale.length === 0) {
    console.log(
      `output/ clean — no dated folders older than ${retentionDays} days (${dirs.length} folder(s) kept).`,
    );
    return;
  }

  console.log(
    `${dryRun ? '[dry-run] would delete' : 'Deleting'} ${stale.length} folder(s) older than ${retentionDays} days:`,
  );
  for (const name of stale) {
    console.log(`  output/${name}`);
    if (!dryRun)
      rmSync(resolve(outputDir, name), { recursive: true, force: true });
  }
  console.log(
    dryRun
      ? '[dry-run] no files removed.'
      : `Removed ${stale.length} folder(s).`,
  );
}

/**
 * Operator entry point, run only when this file *is* the process entry.
 *
 * It used to call `main()` unconditionally at import time, so importing this
 * module to test it would read argv, stat the real `output/` tree and — on any
 * run without `--dry-run` — **delete the developer's dated output folders.**
 * That is why this file had no test: the only way to reach the sweep was to
 * perform it. The `staleOutputDirs` decision was already pure and covered; what
 * nothing could reach was the half that decides whether anything is DELETED.
 *
 * The guard compares the resolved entry path rather than testing for a bare
 * `import.meta.main`, which Node does not define. Mirrors run-retry.ts,
 * run-pipeline.ts, update-commission.ts and update-performance.ts.
 */
const entry = process.argv[1];
if (entry !== undefined && resolve(entry) === fileURLToPath(import.meta.url)) {
  main();
}
