import 'dotenv/config';
import { resolve } from 'path';
import { fileURLToPath } from 'url';
import { readProductQueue, readVideoQueue, readLastRun } from '../src/shared/state.js';
import { getDailyBriefing } from '../src/content-manager/index.js';

/**
 * Queue status entry point (`npm run queue`). The only pure read among the ten
 * operator entry points: it writes nothing and takes no lock, so what is worth
 * pinning is the triage it performs rather than any side effect.
 *
 * Two of its groupings are decisions, not formatting. `failed` is the three
 * retryable stage failures and deliberately excludes `dead_letter`, which gets
 * its own section — conflating them would tell the operator to `npm run retry`
 * products that the retry policy will never pick up. And a product counted in
 * the status tally is not necessarily listed below it: the tally covers every
 * status, the sections cover five.
 *
 * The guard compares the resolved entry path rather than testing for a bare
 * `import.meta.main`, which Node does not define. Mirrors the other guarded
 * entry points.
 */
export function main(): void {
  console.log('\n=== Health is Wealth — Queue Status ===\n');

  // Product queue
  const queue = readProductQueue();
  const byStatus = new Map<string, number>();
  for (const p of queue) {
    byStatus.set(p.status, (byStatus.get(p.status) ?? 0) + 1);
  }

  console.log(`Product queue: ${queue.length} total`);
  for (const [status, count] of byStatus) {
    console.log(`  ${status}: ${count}`);
  }

  // Show queued products
  const queued = queue.filter((p) => p.status === 'queued');
  if (queued.length > 0) {
    console.log('\nQueued (awaiting assets):');
    for (const p of queued) {
      console.log(`  [${p.score}] ${p.productName.slice(0, 55)} — ${p.price}`);
    }
  }

  const ready = queue.filter((p) => p.status === 'assets_ready');
  if (ready.length > 0) {
    console.log('\nAssets ready (awaiting script/video):');
    for (const p of ready) {
      console.log(`  ${p.productName.slice(0, 55)} — ${p.category}`);
    }
  }

  // Failed products
  const failed = queue.filter((p) =>
    p.status === 'assets_failed' || p.status === 'script_failed' || p.status === 'video_failed',
  );
  if (failed.length > 0) {
    console.log(`\nFailed (${failed.length}):`);
    for (const p of failed) {
      const retries = p.retryCount ?? 0;
      console.log(`  [${p.status}] ${retries > 0 ? `${retries} retries ` : ''}${p.productName.slice(0, 50)}`);
    }
    console.log('  Run: npm run retry');
  }

  // Dead-letter products
  const deadLetters = queue.filter((p) => p.status === 'dead_letter');
  if (deadLetters.length > 0) {
    console.log(`\nDead-lettered (${deadLetters.length}):`);
    for (const p of deadLetters) {
      console.log(`  ${p.tiktokShopId}  ${p.retryCount ?? 0} retries  ${p.productName.slice(0, 50)}`);
    }
  }

  // Video queue
  const videoQueue = readVideoQueue();
  if (videoQueue.length > 0) {
    console.log(`\nVideos ready to post: ${videoQueue.length}`);
    for (const v of videoQueue) {
      console.log(`  ${v.productName.slice(0, 55)} — post at ${new Date(v.suggestedPostTime).toLocaleString()}`);
    }
  }

  // Last run
  const lastRun = readLastRun();
  if (lastRun) {
    console.log(`\nLast run: ${new Date(lastRun.timestamp).toLocaleString()}`);
    console.log(`  Products found: ${lastRun.productsFound}`);
    if (lastRun.errors.length > 0) {
      console.log(`  Errors: ${lastRun.errors.length}`);
    }
  }

  // Daily briefing
  console.log('\n' + getDailyBriefing());
}

const entry = process.argv[1];
if (entry !== undefined && resolve(entry) === fileURLToPath(import.meta.url)) {
  main();
}
