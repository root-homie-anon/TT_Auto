import 'dotenv/config';
import { resolve } from 'path';
import { fileURLToPath } from 'url';
import { runResearcher } from '../src/researcher/index.js';
import { writeLastRun } from '../src/shared/state.js';

/**
 * Researcher entry point (`npm run research`). Not a read: `writeLastRun` is
 * the only writer of the record `check-queue.ts` prints as "Last run" and that
 * the dashboard reads, and it is written on BOTH paths — `currentStage: 'done'`
 * on success, `'failed'` on a throw. So importing this module used to overwrite
 * the operator's view of the last pipeline run, which is why it had no test.
 *
 * `runResearcher()` has already written whatever it queued before it throws, so
 * the failure record's `productsFound: 0` describes this script's return value
 * and not the product queue. That is why the failure path reports `'failed'`
 * rather than a count — the count would be a claim this script cannot make.
 *
 * The guard compares the resolved entry path rather than testing for a bare
 * `import.meta.main`, which Node does not define. Mirrors the other guarded
 * entry points.
 */
export async function main(): Promise<void> {
  console.log('\n=== Health is Wealth — Researcher ===\n');

  const startTime = Date.now();
  const errors: string[] = [];

  try {
    const products = await runResearcher();
    const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);

    console.log(`\n--- Results ---`);
    console.log(`Products queued: ${products.length}`);
    console.log(`Time: ${elapsed}s`);

    if (products.length > 0) {
      console.log('\nQueued products:');
      for (const p of products) {
        console.log(`  [${p.score}] ${p.productName.slice(0, 60)} — ${p.price} (sold: ${p.soldCount.toLocaleString()})`);
      }
    }

    writeLastRun({
      timestamp: new Date().toISOString(),
      productsFound: products.length,
      videosProduced: 0,
      errors,
      currentStage: 'done',
      stageStartedAt: new Date().toISOString(),
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`\nFatal error: ${message}`);
    errors.push(message);

    writeLastRun({
      timestamp: new Date().toISOString(),
      productsFound: 0,
      videosProduced: 0,
      errors,
      currentStage: 'failed',
      stageStartedAt: new Date().toISOString(),
    });

    process.exit(1);
  }
}

const entry = process.argv[1];
if (entry !== undefined && resolve(entry) === fileURLToPath(import.meta.url)) {
  main();
}
