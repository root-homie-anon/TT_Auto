import 'dotenv/config';
import { readFileSync, existsSync } from 'fs';
import { resolve } from 'path';
import { fileURLToPath } from 'url';
import { readProductQueue, writeProductQueue } from '../src/shared/state.js';
import {
  parseCommissionArgs,
  parseCommissionEntry,
} from '../src/shared/commission-args.js';
import type { QueuedProduct } from '../src/shared/types.js';

/**
 * Set commission rates on queued products.
 *
 * Every decision about what the input means belongs to `shared/commission-args.ts`,
 * which is pure and tested. This file owns only the effects: reading argv, reading
 * the file, printing, exiting, and the single write.
 */

export function printUsage(): void {
  console.log('Set commission rates for queued products.\n');
  console.log('Usage:');
  console.log('  tsx scripts/update-commission.ts <product-id> <rate>');
  console.log('  tsx scripts/update-commission.ts --file commissions.json\n');
  console.log('Rate is a decimal (e.g., 0.15 for 15%).\n');
  console.log('JSON file format:');
  console.log('  [{ "productId": "abc123", "rate": 0.15 }]\n');

  const queue = readProductQueue();
  if (queue.length > 0) {
    console.log('Current products:');
    for (const p of queue) {
      const rate = p.commissionRate !== null ? `${(p.commissionRate * 100).toFixed(1)}%` : 'not set';
      console.log(`  ${p.tiktokShopId}  ${rate}  ${p.productName.slice(0, 50)}`);
    }
  } else {
    console.log('No products in queue.');
  }
}

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

/** Apply validated rates to the queue in memory. Returns how many rows changed. */
export function applyRates(queue: QueuedProduct[], rates: ReadonlyMap<string, number>): number {
  let updated = 0;
  for (const product of queue) {
    const rate = rates.get(product.tiktokShopId);
    if (rate === undefined) continue;
    product.commissionRate = rate;
    console.log(`[commission] Set ${product.tiktokShopId} → ${(rate * 100).toFixed(1)}%`);
    updated++;
  }
  return updated;
}

export function readEntries(filePath: string): unknown {
  let raw: string;
  try {
    raw = readFileSync(filePath, 'utf-8');
  } catch (err) {
    return fail(`Could not read ${filePath}: ${(err as Error).message}`);
  }
  try {
    return JSON.parse(raw);
  } catch (err) {
    // The shipped script let this throw, so a stray comma printed a stack trace.
    return fail(`${filePath} is not valid JSON: ${(err as Error).message}`);
  }
}

export function runBulk(filePath: string): void {
  if (!existsSync(filePath)) {
    fail(`File not found: ${filePath}`);
  }

  const entries = readEntries(filePath);
  if (!Array.isArray(entries)) {
    fail('JSON file must contain an array of { productId, rate } objects');
  }
  if (entries.length === 0) {
    fail(`${filePath} contains no entries`);
  }

  const parsed = entries.map((entry, index) => parseCommissionEntry(entry, index));
  const problems = parsed.flatMap((p) => (p.ok ? [] : [p.message]));

  const queue = readProductQueue();
  const known = new Set(queue.map((p) => p.tiktokShopId));
  for (const entry of parsed) {
    if (entry.ok && !known.has(entry.productId)) {
      problems.push(`${entry.productId} is not in the product queue`);
    }
  }

  // Validate the whole payload before writing any of it. The shipped script
  // wrote each entry as it went, so a file whose third entry was junk still
  // persisted the first two — and, when two entries shared a productId, the
  // junk one overwrote the good one and the run still reported success.
  if (problems.length > 0) {
    console.error(`Refusing to apply ${filePath} — ${problems.length} problem(s), nothing was written:`);
    for (const problem of problems) console.error(`  ${problem}`);
    process.exit(1);
  }

  const rates = new Map<string, number>();
  for (const entry of parsed) {
    if (entry.ok) rates.set(entry.productId, entry.rate);
  }

  const updated = applyRates(queue, rates);
  writeProductQueue(queue);
  console.log(`\nUpdated ${updated} product${updated === 1 ? '' : 's'}`);
}

export function runSingle(productId: string, rate: number): void {
  const queue = readProductQueue();
  if (!queue.some((p) => p.tiktokShopId === productId)) {
    fail(`Product ${productId} not found in queue`);
  }

  const updated = applyRates(queue, new Map([[productId, rate]]));
  writeProductQueue(queue);
  console.log(`\nUpdated ${updated} product${updated === 1 ? '' : 's'}`);
}

export function main(): void {
  const parsed = parseCommissionArgs(process.argv.slice(2));

  switch (parsed.kind) {
    case 'usage':
      printUsage();
      return;
    case 'error':
      fail(parsed.message);
      return;
    case 'bulk':
      runBulk(parsed.filePath);
      return;
    case 'single':
      runSingle(parsed.productId, parsed.rate);
      return;
  }
}

/*
 * Run only when this file is the process entry point.
 *
 * It used to call `main()` unconditionally at import time, so none of the effect
 * seams above could be reached from a test: importing the module to exercise
 * `runBulk` would read argv, read the real product queue, and write it back. The
 * decisions were already covered — `shared/commission-args.ts` is pure and
 * tested — but the half that decides whether anything is *written* was not.
 *
 * The guard compares the resolved entry path rather than testing for a bare
 * `import.meta.main`, which Node does not define. Mirrors run-retry.ts and
 * run-pipeline.ts.
 */
const entry = process.argv[1];
if (entry !== undefined && resolve(entry) === fileURLToPath(import.meta.url)) {
  main();
}
