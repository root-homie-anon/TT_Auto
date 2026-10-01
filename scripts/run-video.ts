import 'dotenv/config';
import { readFileSync, existsSync } from 'fs';
import { resolve } from 'path';
import { fileURLToPath } from 'url';
import { readProductQueue, writeProductQueue } from '../src/shared/state.js';
import { getProjectRoot } from '../src/shared/config.js';
import { writeScript } from '../src/scriptwriter/index.js';
import { produceVideo } from '../src/video-producer/index.js';
import { buildPostingPackage } from '../src/content-manager/index.js';
import { acquireLock, releaseLock, getLockInfo } from '../src/shared/lock.js';
import type { AssetManifest, ProductScript } from '../src/shared/types.js';

/**
 * Single-product video entry point (`npm run video <product-id>`). Takes the
 * pipeline lock, so every exit after `acquireLock` has to give it back.
 *
 * It previously did not. `releaseLock()` sat on the happy path only, and the
 * three failure exits inside the locked region used `process.exit(1)`, which
 * terminates without unwinding — so a `finally` alone would not have fixed it
 * either. A missing asset manifest is a routine outcome ("run asset collection
 * first"), and it stranded `state/.lock` naming a pid that no longer exists.
 * `acquireLock` then refuses the lock to everything else — the pipeline, the
 * retry runner — for `maxRunMinutes * 2`, because a dead pid inside the run
 * window is deliberately respected rather than reclaimed (`lock.ts:78-86`).
 *
 * So the locked region now sets `process.exitCode` and returns instead of
 * exiting, which lets the `finally` run and keeps the observable exit status.
 * Mirrors the try/finally that `run-pipeline.ts` and `run-retry.ts` already use;
 * like them, this file now holds no `process.exit` inside the lock.
 *
 * The guard compares the resolved entry path rather than testing for a bare
 * `import.meta.main`, which Node does not define. Mirrors the other guarded
 * entry points.
 */
export async function main(): Promise<void> {
  const productId = process.argv[2];

  if (!productId) {
    console.log('Usage: tsx scripts/run-video.ts <product-id>');
    console.log('');

    const queue = readProductQueue();
    const ready = queue.filter((p) =>
      p.status === 'assets_ready' || p.status === 'script_ready',
    );

    if (ready.length > 0) {
      console.log('Products ready for video generation:');
      for (const p of ready) {
        console.log(`  ${p.tiktokShopId}  [${p.status}]  ${p.productName.slice(0, 50)}`);
      }
    } else {
      console.log('No products ready. Run the pipeline first.');
    }
    return;
  }

  const queue = readProductQueue();
  const product = queue.find((p) => p.tiktokShopId === productId || p.id === productId);

  if (!product) {
    console.error(`Product not found: ${productId}`);
    process.exit(1);
  }

  if (!acquireLock('run-video')) {
    const info = getLockInfo();
    console.error(`Pipeline is locked by process ${info?.pid} (${info?.label}) since ${info?.since}`);
    process.exit(1);
  }

  try {
    const root = getProjectRoot();
    const manifestPath = resolve(root, 'output', 'assets', product.tiktokShopId, 'meta.json');

    if (!existsSync(manifestPath)) {
      console.error(`No asset manifest found for ${product.tiktokShopId}. Run asset collection first.`);
      process.exitCode = 1;
      return;
    }

    const manifest = JSON.parse(readFileSync(manifestPath, 'utf-8')) as AssetManifest;

    // Step 1: Generate script (if not already done)
    let script: ProductScript | null = null;
    const scriptPath = resolve(root, 'output', 'assets', product.tiktokShopId, 'script.json');

    if (existsSync(scriptPath) && product.status !== 'assets_ready') {
      script = JSON.parse(readFileSync(scriptPath, 'utf-8')) as ProductScript;
      console.log(`Using existing script for ${product.productName.slice(0, 50)}`);
    } else {
      console.log('--- Generating script ---');
      const outcome = await writeScript(product, manifest);
      if (!outcome.ok) {
        console.error(outcome.error);
        process.exitCode = 1;
        return;
      }
      script = outcome.script;
      const q = readProductQueue();
      const idx = q.findIndex((p) => p.id === product.id);
      if (idx !== -1) {
        q[idx]!.status = 'script_ready';
        writeProductQueue(q);
      }
    }

    // Step 2: Produce video
    console.log('--- Producing video ---');
    const videoOutcome = await produceVideo(product, script, manifest);

    if (!videoOutcome.ok) {
      console.error(videoOutcome.error);
      process.exitCode = 1;
      return;
    }
    const result = videoOutcome.result;

    // Step 3: Update status and package
    const q = readProductQueue();
    const idx = q.findIndex((p) => p.id === product.id);
    if (idx !== -1) {
      q[idx]!.status = 'video_ready';
      writeProductQueue(q);
    }

    console.log('--- Packaging for posting ---');
    const pkg = buildPostingPackage(product, result.videoPath);
    if (pkg) {
      console.log(`\nPosting package created at: output/ready/${product.tiktokShopId}/`);
    }
  } finally {
    releaseLock();
  }
}

const entry = process.argv[1];
if (entry !== undefined && resolve(entry) === fileURLToPath(import.meta.url)) {
  main();
}
