import 'dotenv/config';
import { readFileSync, existsSync } from 'fs';
import { resolve } from 'path';
import { fileURLToPath } from 'url';
import { updatePerformance } from '../src/analyst/index.js';
import { readPosted } from '../src/shared/state.js';
import {
  parseMetricsArgs,
  parseMetricEntry,
  UPDATE_PERF_USAGE_LINES,
} from '../src/shared/metrics-args.js';

/**
 * Operator entry point for typing measured figures back into the posted log.
 *
 * Only the impure half lives here — argv, the file read, printing and exit codes.
 * Every decision about what the input means belongs to `shared/metrics-args.ts`,
 * where it is tested; see that module for why each rejection exists.
 */

export function printUsage(): void {
  for (const line of UPDATE_PERF_USAGE_LINES) {
    console.log(line);
  }

  const posted = readPosted();
  if (posted.length > 0) {
    console.log('\nPosted videos:');
    for (const p of posted) {
      const v = p.performance.views;
      console.log(
        `  ${p.productId}  ${v > 0 ? `${v.toLocaleString()} views` : 'no data'}  ${p.productName.slice(0, 50)}`,
      );
    }
  } else {
    console.log('\nNo posted videos yet.');
  }
}

export function runBulk(filePath: string): void {
  if (!existsSync(filePath)) {
    console.error(`File not found: ${filePath}`);
    process.exit(1);
  }

  let entries: unknown;
  try {
    entries = JSON.parse(readFileSync(filePath, 'utf-8'));
  } catch (error) {
    console.error(`${filePath} is not valid JSON: ${(error as Error).message}`);
    process.exit(1);
  }

  if (!Array.isArray(entries)) {
    console.error('JSON file must contain an array of metric objects');
    process.exit(1);
  }

  // Validate the whole file before writing any of it. A bulk import is one
  // operator action; applying the first half and rejecting the second leaves the
  // posted log in a state no one asked for and no message describes.
  const parsed = entries.map((entry, index) => parseMetricEntry(entry, index));
  const rejected = parsed.filter((entry) => !entry.ok);

  if (rejected.length > 0) {
    for (const entry of rejected) {
      console.error(entry.message);
    }
    console.error(`\nNothing was written — ${rejected.length} of ${parsed.length} entries are invalid.`);
    process.exit(1);
  }

  let updated = 0;
  let missing = 0;
  for (const entry of parsed) {
    if (!entry.ok) continue;
    if (updatePerformance(entry.productId, entry.metrics)) {
      updated++;
    } else {
      missing++;
    }
  }

  console.log(`\nUpdated ${updated} of ${parsed.length} videos`);
  if (missing > 0) {
    // Previously these counted as updates, so an import whose ids were all stale
    // printed the same line as one that worked.
    console.error(
      `${missing} product id${missing === 1 ? ' was' : 's were'} not in the posted log`,
    );
    process.exit(1);
  }
}

export function main(): void {
  const parsed = parseMetricsArgs(process.argv.slice(2));

  switch (parsed.kind) {
    case 'usage':
      printUsage();
      return;

    case 'error':
      console.error(parsed.message);
      console.error('\nRun with --help for usage.');
      process.exit(1);
      return;

    case 'bulk':
      runBulk(parsed.filePath);
      return;

    case 'single':
      if (!updatePerformance(parsed.productId, parsed.metrics)) {
        process.exit(1);
      }
      return;
  }
}

/**
 * Operator entry point, run only when this file *is* the process entry.
 *
 * It used to call `main()` unconditionally at import time, so none of the seams
 * above could be reached from a test: importing the module to exercise `runBulk`
 * would read argv and, on the `usage` path, the real posted log. The decisions
 * were already covered — `shared/metrics-args.ts` is pure and tested — but the
 * half deciding whether anything is WRITTEN, and the exit code the operator's
 * shell sees, were not.
 *
 * The guard compares the resolved entry path rather than testing for a bare
 * `import.meta.main`, which Node does not define. Mirrors run-retry.ts,
 * run-pipeline.ts and update-commission.ts.
 */
const entry = process.argv[1];
if (entry !== undefined && resolve(entry) === fileURLToPath(import.meta.url)) {
  main();
}
