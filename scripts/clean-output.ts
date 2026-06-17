import { readdirSync, rmSync, statSync, existsSync } from 'fs';
import { resolve } from 'path';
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
function resolveRetentionDays(): number {
  const configured = loadConfig().content?.outputRetentionDays;
  return typeof configured === 'number' &&
    Number.isFinite(configured) &&
    configured >= 0
    ? configured
    : DEFAULT_OUTPUT_RETENTION_DAYS;
}

function main(): void {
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

main();
