import 'dotenv/config';
import { readFileSync, existsSync } from 'fs';
import { resolve } from 'path';
import { getProjectRoot, loadConfig, validateEnvironment } from '../src/shared/config.js';
import {
  readProductQueue,
  writeProductQueue,
  getRetryableProducts,
  appendError,
} from '../src/shared/state.js';
import {
  hasFfmpegHalt,
  isRetryableStatus,
  retryStage,
  mergeRetryOverrides,
  planFailureOutcome,
  resolvePolicy,
  retryOverridesFromConfig,
  type FailedStatus,
  type RetryConfigOverrides,
} from '../src/shared/retry-policy.js';
import { acquireLock, releaseLock, getLockInfo } from '../src/shared/lock.js';
import { collectAssets } from '../src/asset-collector/index.js';
import { writeScript } from '../src/scriptwriter/index.js';
import { produceVideo } from '../src/video-producer/index.js';
import type { QueuedProduct, AssetManifest, ProductScript } from '../src/shared/types.js';

function loadManifest(productId: string): AssetManifest | null {
  const path = resolve(getProjectRoot(), 'output', 'assets', productId, 'meta.json');
  if (!existsSync(path)) return null;
  return JSON.parse(readFileSync(path, 'utf-8')) as AssetManifest;
}

function loadScript(productId: string): ProductScript | null {
  const path = resolve(getProjectRoot(), 'output', 'assets', productId, 'script.json');
  if (!existsSync(path)) return null;
  return JSON.parse(readFileSync(path, 'utf-8')) as ProductScript;
}

function parseArgs(): {
  statusFilter: string | null;
  productFilter: string | null;
  overrides: RetryConfigOverrides | undefined;
  dryRun: boolean;
} {
  const args = process.argv.slice(2);
  let statusFilter: string | null = null;
  let productFilter: string | null = null;
  let cliOverrides: RetryConfigOverrides | undefined;
  let dryRun = false;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === '--status' && args[i + 1]) {
      statusFilter = args[++i]!;
    } else if (arg === '--product' && args[i + 1]) {
      productFilter = args[++i]!;
    } else if (arg === '--max-attempts' && args[i + 1]) {
      const raw = args[++i]!;
      const maxAttempts = Number(raw);
      // A non-numeric flag used to sail through as NaN, which no comparison is ever
      // true against — the cap silently stopped existing. Refuse it loudly instead.
      if (!Number.isInteger(maxAttempts) || maxAttempts < 1) {
        console.error(`--max-attempts must be a positive integer, got "${raw}".`);
        process.exit(1);
      }
      cliOverrides = {
        maxAttempts: { assets: maxAttempts, script: maxAttempts, video: maxAttempts },
      };
    } else if (arg === '--dry-run') {
      dryRun = true;
    } else if (arg === '--help' || arg === '-h') {
      console.log('Retry failed products in the pipeline, per docs/architecture/retry-policy.md.\n');
      console.log('Usage:');
      console.log('  npm run retry                           # retry every eligible failed product');
      console.log('  npm run retry -- --status assets_failed  # retry only asset failures');
      console.log('  npm run retry -- --product <id>          # retry a specific product');
      console.log('  npm run retry -- --dry-run               # show what would be retried');
      console.log('  npm run retry -- --max-attempts 5        # per-stage cap for all three stages');
      console.log('');
      console.log('Eligibility (per-stage caps, cooldowns and structural-failure filters) comes');
      console.log('from the policy table; defaults are assets 3/30m, script 3/5m, video 2/60m.');
      console.log('config.json retry.{maxAttempts,cooldownMinutes}.{assets,script,video} override');
      console.log('those defaults; --max-attempts overrides both, for all three stages.');
      process.exit(0);
    }
  }

  // config.json under the flag: a --max-attempts on the command line is a deliberate
  // one-off and outranks the file, but only for the values it actually names. Anything it
  // leaves alone still comes from config.json, and anything config.json leaves alone still
  // comes from the decision table.
  const fromConfig = retryOverridesFromConfig(loadConfig().retry);
  for (const warning of fromConfig.warnings) {
    console.warn(
      `Ignoring config.json ${warning.key}=${JSON.stringify(warning.value)} — ${warning.reason}. Using the default.`,
    );
  }
  const overrides = mergeRetryOverrides(fromConfig.overrides, cliOverrides);

  return { statusFilter, productFilter, overrides, dryRun };
}

async function retryProduct(
  product: QueuedProduct,
  overrides: RetryConfigOverrides | undefined,
): Promise<boolean> {
  const failedStatus = product.status;
  if (!isRetryableStatus(failedStatus)) {
    console.error(`[retry] Unknown failed status: ${failedStatus}`);
    return false;
  }

  const policy = resolvePolicy(failedStatus, overrides);
  const inputStatus = policy.retryableTo;
  const attempt = (product.retryCount ?? 0) + 1;
  const label = product.productName.slice(0, 50);

  console.log(`\n[retry] Retrying ${label} (global attempt ${attempt}, ${retryStage(failedStatus)} cap ${policy.maxAttempts})`);
  console.log(`[retry] ${failedStatus} → reset to ${inputStatus}`);

  // Reset status and persist before calling step function
  const queue = readProductQueue();
  const idx = queue.findIndex((p) => p.id === product.id);
  if (idx === -1) {
    console.error(`[retry] Product ${product.id} not found in queue`);
    return false;
  }
  const historyBefore = (queue[idx]!.failHistory ?? []).length;
  queue[idx]!.status = inputStatus;
  queue[idx]!.retryCount = attempt;
  queue[idx]!.lastRetryAt = new Date().toISOString();
  writeProductQueue(queue);

  let success = false;
  // Used only when the stage returns without recording a FailRecord of its own.
  // The strings are the §6 structural signatures so a corrupt on-disk state
  // dead-letters for operator triage instead of burning the attempt budget.
  let failureError = 'Retry failed';

  try {
    if (failedStatus === 'assets_failed') {
      const manifest = await collectAssets(product);
      success = manifest !== null;
    } else if (failedStatus === 'script_failed') {
      const manifest = loadManifest(product.tiktokShopId);
      if (!manifest) {
        console.error(`[retry] No manifest on disk for ${product.tiktokShopId} — cannot retry script`);
        failureError = 'Asset manifest not found';
        success = false;
      } else {
        const script = await writeScript(product, manifest);
        success = script !== null;
      }
    } else if (failedStatus === 'video_failed') {
      const manifest = loadManifest(product.tiktokShopId);
      const script = loadScript(product.tiktokShopId);
      if (!manifest || !script) {
        const missing = !manifest ? 'manifest' : 'script';
        console.error(`[retry] No ${missing} on disk for ${product.tiktokShopId} — cannot retry video`);
        failureError = !manifest ? 'Missing manifest file on disk' : 'Missing script file on disk';
        success = false;
      } else {
        const result = await produceVideo(product, script, manifest);
        success = result !== null;
      }
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`[retry] Error: ${message}`);
    failureError = message;
    appendError({
      timestamp: new Date().toISOString(),
      agent: 'retry',
      message: `Retry attempt ${attempt} failed: ${message}`,
      productId: product.tiktokShopId,
    });
  }

  // Update status based on result
  const currentQueue = readProductQueue();
  const currentIdx = currentQueue.findIndex((p) => p.id === product.id);
  if (currentIdx !== -1) {
    const p = currentQueue[currentIdx]!;
    const now = new Date().toISOString();

    if (success) {
      // Step function already set the next status via its own queue write,
      // but ensure retryCount is preserved
      p.retryCount = attempt;
      p.lastRetryAt = now;
      writeProductQueue(currentQueue);
      console.log(`[retry] ✓ Success — ${label}`);
    } else {
      // The stage modules append their own FailRecord (with the real error) when
      // they fail. Only record one here when they did not — a second record for
      // one attempt would spend two of the stage's attempts on it.
      const history = p.failHistory ?? [];
      if (history.length === historyBefore) {
        history.push({ status: failedStatus, error: failureError, timestamp: now, attempt });
      }
      const latestError =
        [...history].reverse().find((r) => r.status === failedStatus)?.error ?? failureError;

      const outcome = planFailureOutcome({
        failedStatus,
        failHistory: history,
        error: latestError,
        attempt,
        timestamp: now,
        overrides,
      });
      if (outcome.escalation) history.push(outcome.escalation);

      p.failHistory = history;
      p.status = outcome.status;
      p.retryCount = attempt;
      p.lastRetryAt = now;

      const stageAttempts = history.filter((r) => r.status === failedStatus).length;
      if (outcome.status === 'dead_letter') {
        console.log(`[retry] ✗ Dead-lettered (${latestError}) — ${label}`);
      } else {
        console.log(`[retry] ✗ Failed (${stageAttempts}/${policy.maxAttempts} ${retryStage(failedStatus)} attempts) — ${label}`);
      }

      writeProductQueue(currentQueue);
    }
  }

  return success;
}

async function main(): Promise<void> {
  const { statusFilter, productFilter, overrides, dryRun } = parseArgs();

  console.log('\n=== Health is Wealth — Retry Failed Products ===\n');

  validateEnvironment();

  if (!acquireLock('retry')) {
    const info = getLockInfo();
    console.error(`Pipeline is locked by process ${info?.pid} (${info?.label}) since ${info?.since}`);
    console.error('Wait for it to finish or remove state/.lock if the process is dead.');
    process.exit(1);
  }

  try {
    // Eligibility comes from the retry-policy contract — per-stage caps, per-stage
    // cooldowns and the structural-failure filter — so the manual runner and the
    // in-run sweep in run-pipeline.ts agree on what "retryable" means.
    let candidates = getRetryableProducts(new Date(), overrides);

    if (statusFilter) {
      candidates = candidates.filter((p) => p.status === statusFilter);
    }
    if (productFilter) {
      candidates = candidates.filter(
        (p) => p.tiktokShopId === productFilter || p.id === productFilter,
      );
    }

    // ffmpeg-missing is environmental (§6): every video retry would fail the same
    // way, so the whole video stage sits this run out rather than each product
    // spending an attempt on it.
    if (hasFfmpegHalt(candidates)) {
      console.error('[retry] ffmpeg not installed or not in PATH — skipping all video_failed retries. Fix ffmpeg before re-running.');
      appendError({
        timestamp: new Date().toISOString(),
        agent: 'retry',
        message: 'ffmpeg not installed or not in PATH — video_failed retries skipped',
      });
      candidates = candidates.filter((p) => p.status !== 'video_failed');
    }

    if (candidates.length === 0) {
      console.log('No failed products to retry.');

      // Show dead-lettered products if any
      const queue = readProductQueue();
      const deadLetters = queue.filter((p) => p.status === 'dead_letter');
      if (deadLetters.length > 0) {
        console.log(`\n${deadLetters.length} dead-lettered product(s):`);
        for (const p of deadLetters) {
          console.log(`  ${p.tiktokShopId}  ${p.retryCount ?? 0} retries  ${p.productName.slice(0, 50)}`);
        }
      }
      return;
    }

    console.log(`Found ${candidates.length} product(s) to retry:\n`);
    for (const p of candidates) {
      const failedStatus = p.status as FailedStatus;
      const stageAttempt = (p.failHistory ?? []).filter((r) => r.status === failedStatus).length + 1;
      const cap = resolvePolicy(failedStatus, overrides).maxAttempts;
      console.log(`  ${p.tiktokShopId}  [${p.status}]  attempt ${stageAttempt}/${cap}  ${p.productName.slice(0, 40)}`);
    }

    if (dryRun) {
      console.log('\n--dry-run: no action taken.');
      return;
    }

    console.log('');

    let succeeded = 0;
    let failed = 0;
    let deadLettered = 0;

    for (const product of candidates) {
      const ok = await retryProduct(product, overrides);
      if (ok) {
        succeeded++;
      } else {
        const freshQueue = readProductQueue();
        const freshProduct = freshQueue.find((p) => p.id === product.id);
        if (freshProduct?.status === 'dead_letter') {
          deadLettered++;
        } else {
          failed++;
        }
      }
    }

    console.log(`\n--- Retry Summary ---`);
    console.log(`Succeeded:    ${succeeded}`);
    console.log(`Failed:       ${failed}`);
    console.log(`Dead-lettered: ${deadLettered}`);
  } finally {
    releaseLock();
  }
}

main();
