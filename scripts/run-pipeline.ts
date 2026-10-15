import 'dotenv/config';
import { runResearcher } from '../src/researcher/index.js';
import { collectAllAssets } from '../src/asset-collector/index.js';
import { writeAllScripts } from '../src/scriptwriter/index.js';
import { produceAllVideos } from '../src/video-producer/index.js';
import {
  buildPostingPackage,
  getDailyBriefing,
  isAtPostingLimit,
} from '../src/content-manager/index.js';
import { analyzePerformance, generateSignals } from '../src/analyst/index.js';
import { postApprovedVideos } from '../src/poster/index.js';
import { createPlatformPoster } from '../src/poster/platform-poster.js';
import {
  readProductQueue,
  readErrors,
  writeLastRun,
  trimErrors,
  getRetryableProducts,
  updateProduct,
  appendError,
} from '../src/shared/state.js';
import type { PipelineStage } from '../src/shared/types.js';
import { resolve } from 'path';
import { fileURLToPath } from 'url';
import { getProjectRoot, loadConfig, validateEnvironment } from '../src/shared/config.js';
import { acquireLock, releaseLock, getLockInfo } from '../src/shared/lock.js';
import {
  DEFAULT_STAGE_POLICIES,
  retryOverridesFromConfig,
} from '../src/shared/retry-policy.js';
import { selectRetryCandidates } from '../src/shared/retry-runner.js';
import { runPackagingSweep } from '../src/shared/packaging-sweep.js';
import {
  countQueueStatuses,
  mergeRunErrors,
  terminalStage,
} from '../src/shared/run-summary.js';

function printSummary(stats: {
  elapsed: string;
  productsFound: number;
  assetsReady: number;
  assetsFailed: number;
  scriptsReady: number;
  scriptsFailed: number;
  videosProduced: number;
  videosFailed: number;
  packaged: number;
  errors: string[];
}): void {
  const line = '─'.repeat(44);
  console.log(`\n${line}`);
  console.log('  PIPELINE RUN SUMMARY');
  console.log(line);
  console.log(`  Duration:         ${stats.elapsed}s`);
  console.log(`  Products found:   ${stats.productsFound}`);
  console.log(`  Assets collected: ${stats.assetsReady} ok / ${stats.assetsFailed} failed`);
  console.log(`  Scripts written:  ${stats.scriptsReady} ok / ${stats.scriptsFailed} failed`);
  console.log(`  Videos produced:  ${stats.videosProduced} ok / ${stats.videosFailed} failed`);
  console.log(`  Packages built:   ${stats.packaged}`);
  if (stats.errors.length > 0) {
    console.log(`  Errors:           ${stats.errors.length}`);
    for (const err of stats.errors) {
      console.log(`    - ${err}`);
    }
  } else {
    console.log('  Errors:           none');
  }
  console.log(line);
}

export async function main(): Promise<void> {
  console.log('\n=== Health is Wealth — Full Pipeline ===\n');

  validateEnvironment();

  if (!acquireLock('pipeline')) {
    const info = getLockInfo();
    console.error(`Pipeline is locked by process ${info?.pid} (${info?.label}) since ${info?.since}`);
    process.exit(1);
  }

  // Trim old errors at start of each run
  trimErrors();

  const startTime = Date.now();
  const errors: string[] = [];
  let productsFound = 0;
  let videosProduced = 0;
  let packaged = 0;

  // Helper to write a per-stage heartbeat into last-run.json
  function writeHeartbeat(stage: PipelineStage): void {
    writeLastRun({
      timestamp: new Date().toISOString(),
      productsFound,
      videosProduced,
      errors: [...errors],
      currentStage: stage,
      stageStartedAt: new Date().toISOString(),
    });
  }

  try {
    // Retry sweep — reset eligible failed products before research begins
    console.log('--- Retry Sweep ---');
    const sweepNow = new Date();
    const { overrides: retryOverrides, warnings } = retryOverridesFromConfig(loadConfig().retry);
    for (const warning of warnings) {
      console.warn(
        `[retry-sweep] Ignoring config.json ${warning.key}=${JSON.stringify(warning.value)} — ${warning.reason}. Using the default.`,
      );
    }
    const retryable = getRetryableProducts(sweepNow, retryOverrides, new Date(startTime));

    if (retryable.length === 0) {
      console.log('[retry-sweep] No products eligible for retry');
    } else {
      // The ffmpeg stage-wide halt and the eligible-set narrowing are the same
      // decision `run-retry.ts` makes, so both runners ask the one function —
      // which is what makes "both agree on what retryable means" true rather
      // than a thing two copies of the logic are supposed to keep doing.
      const { selected, ffmpegHalted } = selectRetryCandidates({ eligible: retryable });

      if (ffmpegHalted) {
        console.error('[retry-sweep] ffmpeg not installed or not in PATH — skipping all video_failed retries. Fix ffmpeg installation before re-running.');
        appendError({
          timestamp: sweepNow.toISOString(),
          agent: 'retry-sweep',
          level: 'error',
          message: 'ffmpeg not installed or not in PATH — video_failed retries skipped for this run',
        });
      }

      for (const product of selected) {
        const fromState = product.status as keyof typeof DEFAULT_STAGE_POLICIES;
        const policy = DEFAULT_STAGE_POLICIES[fromState];
        const toState = policy.retryableTo;
        const attempt = (product.retryCount ?? 0) + 1;

        console.log(`[retry-sweep] ${product.id} (${product.productName.slice(0, 40)}) ${fromState} → ${toState} (attempt ${attempt})`);

        updateProduct(product.id, {
          status: toState,
          retryCount: attempt,
          lastRetryAt: sweepNow.toISOString(),
        });

        appendError({
          timestamp: sweepNow.toISOString(),
          agent: 'retry-sweep',
          level: 'info',
          message: `Retry sweep: reset ${fromState} → ${toState}`,
          productId: product.id,
          details: JSON.stringify({ fromState, toState, attempt }),
        });
      }

      console.log(`[retry-sweep] Reset ${selected.length} product(s) for retry`);
    }

    // Step 1: Research
    console.log('--- Step 1: Research ---');
    writeHeartbeat('research');
    const products = await runResearcher();
    productsFound = products.length;

    if (products.length === 0) {
      console.log('No products found — pipeline stopping');
      return;
    }

    // Step 2: Collect assets
    console.log('\n--- Step 2: Asset Collection ---');
    writeHeartbeat('assets');
    await collectAllAssets();

    // Step 3: Generate scripts
    console.log('\n--- Step 3: Script Generation ---');
    writeHeartbeat('script');
    await writeAllScripts();

    // Step 4: Produce videos
    console.log('\n--- Step 4: Video Production ---');
    writeHeartbeat('video');
    videosProduced = await produceAllVideos();

    // Step 5: Package for posting
    console.log('\n--- Step 5: Content Packaging ---');
    writeHeartbeat('package');
    const queue = readProductQueue();
    const videoReady = queue.filter((p) => p.status === 'video_ready');
    const today = new Date().toISOString().split('T')[0]!;
    const sweep = runPackagingSweep({
      products: videoReady,
      isAtLimit: isAtPostingLimit,
      packageOne: (product) =>
        buildPostingPackage(
          product,
          resolve(getProjectRoot(), 'output', today, `${product.tiktokShopId}-final.mp4`),
        ),
    });
    packaged = sweep.packagedCount;

    for (const skip of sweep.skipped) {
      console.log(`[pipeline] Packaging skipped for ${skip.productName.slice(0, 50)} — its video is missing or empty; the rest of the queue was packaged anyway`);
    }
    if (sweep.stoppedAtLimit) {
      console.log(`[pipeline] Weekly posting limit reached — ${sweep.held.length} product(s) held in queue`);
    }

    // Step 6: Update analyst signals + performance analysis
    console.log('\n--- Step 6: Analyst ---');
    writeHeartbeat('analyst');
    generateSignals();
    analyzePerformance();

    // Step 7: Auto-post gate (D2e). Inert until features.autoPost flips true AND
    // a real PlatformPoster replaces the not-implemented seam — postApprovedVideos
    // self-guards on the flag, the per-run approval gate, and expiry.
    console.log('\n--- Step 7: Auto-Post Gate ---');
    const posterResult = await postApprovedVideos({ poster: createPlatformPoster() });
    if (
      posterResult.postedCount > 0 ||
      posterResult.skippedCount > 0 ||
      posterResult.failures.length > 0 ||
      posterResult.unrecorded.length > 0
    ) {
      console.log(
        `[poster] posted ${posterResult.postedCount}, skipped ${posterResult.skippedCount}, ` +
          `failed ${posterResult.failures.length}, unrecorded ${posterResult.unrecorded.length}`,
      );
    }
    for (const failure of posterResult.failures) {
      errors.push(`poster: ${failure.videoId} — ${failure.error}`);
    }
    for (const live of posterResult.unrecorded) {
      errors.push(
        `poster: ${live.videoId} is LIVE at ${live.tiktokVideoUrl} but was not recorded ` +
          `— reconcile before re-approving (${live.error})`,
      );
    }

    // Briefing
    console.log('\n' + getDailyBriefing());

  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`\nPipeline error: ${message}`);
    errors.push(message);
  } finally {
    const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);

    // Count statuses from the queue for the summary
    const counts = countQueueStatuses(readProductQueue());

    // Fold in the failures agents logged during this run
    const runErrors = mergeRunErrors({
      caught: errors,
      logged: readErrors(),
      startTime,
    });

    printSummary({
      elapsed,
      productsFound,
      assetsReady: counts.assetsReady,
      assetsFailed: counts.assetsFailed,
      scriptsReady: counts.scriptsReady,
      scriptsFailed: counts.scriptsFailed,
      videosProduced,
      videosFailed: counts.videosFailed,
      packaged,
      errors: runErrors,
    });

    writeLastRun({
      timestamp: new Date().toISOString(),
      productsFound,
      videosProduced,
      errors: runErrors,
      currentStage: terminalStage(runErrors),
      stageStartedAt: new Date().toISOString(),
    });

    releaseLock();
  }
}

/*
 * Run only when this file is the process entry point.
 *
 * It used to call `main()` unconditionally at import time, which is why the
 * pipeline's own entry point had no test file: importing it to reach `main`
 * would validate the environment, acquire the pipeline lock and start doing
 * real research. Same guard and same reason as `run-retry.ts` — the resolved
 * entry path is compared rather than testing for a bare `import.meta.main`,
 * which Node does not define.
 */
const entry = process.argv[1];
if (entry !== undefined && resolve(entry) === fileURLToPath(import.meta.url)) {
  void main();
}
