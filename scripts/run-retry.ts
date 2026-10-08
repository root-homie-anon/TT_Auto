import 'dotenv/config';
import { readFileSync, existsSync } from 'fs';
import { resolve } from 'path';
import { fileURLToPath } from 'url';
import { getProjectRoot, loadConfig, validateEnvironment } from '../src/shared/config.js';
import {
  readProductQueue,
  writeProductQueue,
  getRetryableProducts,
  appendError,
} from '../src/shared/state.js';
import { parseRetryArgs, RETRY_USAGE_LINES } from '../src/shared/retry-args.js';
import {
  isRetryableStatus,
  retryStage,
  mergeRetryOverrides,
  planFailureOutcome,
  resolvePolicy,
  retryOverridesFromConfig,
  type FailedStatus,
  type RetryConfigOverrides,
} from '../src/shared/retry-policy.js';
import {
  resolveRetryInputs,
  selectRetryCandidates,
  shouldRecordFailure,
} from '../src/shared/retry-runner.js';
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

/**
 * Resolve the command line into the sweep's inputs.
 *
 * The parsing decisions live in `src/shared/retry-args.ts` so they can be tested;
 * what stays here is the printing, the exiting, and the layering of `config.json`
 * under the flags.
 *
 * Exported for tests, the same one-line move the entry guard was. Those three
 * things are observable — `process.exit` and the console are injectable seams —
 * and the one that matters is the `console.warn` loop: a mis-typed `config.json`
 * retry key is silently ignored, and that warning naming the key and its value is
 * the only signal an operator ever gets.
 */
export function parseArgs(): {
  statusFilter: string | null;
  productFilter: string | null;
  overrides: RetryConfigOverrides | undefined;
  dryRun: boolean;
} {
  const parsed = parseRetryArgs(process.argv.slice(2));

  if (parsed.kind === 'help') {
    for (const line of RETRY_USAGE_LINES) console.log(line);
    process.exit(0);
  }
  if (parsed.kind === 'error') {
    console.error(parsed.message);
    process.exit(1);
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
  const overrides = mergeRetryOverrides(fromConfig.overrides, parsed.cliOverrides);

  return {
    statusFilter: parsed.statusFilter,
    productFilter: parsed.productFilter,
    overrides,
    dryRun: parsed.dryRun,
  };
}

/**
 * Retry one product through the stage its status names, and record the outcome.
 *
 * Exported for tests. This is the consumer half of the two outcome contracts
 * TD7 and TD8 introduced — the stages now report their own structural reason and
 * this function is what turns that reason into a `FailRecord` and a next status.
 * Everything below it was pinned when those landed; this call site was not,
 * because the script could not be imported without running the whole sweep.
 */
export async function retryProduct(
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
      // The stage reports its own reason (TD7). This branch used to leave
      // `failureError` at 'Retry failed', which matches none of the §6 structural
      // signatures — so a listing that genuinely cannot supply enough images
      // burned its whole attempt budget before dead-lettering as
      // max_attempts_exceeded instead of being recognised structural on retry 1.
      const outcome = await collectAssets(product);
      success = outcome.ok;
      if (!outcome.ok) {
        failureError = outcome.error;
      }
    } else {
      const manifest = loadManifest(product.tiktokShopId);
      // The script stage never reads a script off disk; only the video stage does.
      const script = failedStatus === 'video_failed' ? loadScript(product.tiktokShopId) : null;
      const inputs = resolveRetryInputs({
        failedStatus,
        hasManifest: manifest !== null,
        hasScript: script !== null,
      });

      if (inputs.kind === 'missing') {
        console.error(
          `[retry] No ${inputs.missing} on disk for ${product.tiktokShopId} — cannot retry ${retryStage(failedStatus)}`,
        );
        failureError = inputs.failureError;
        success = false;
      } else if (failedStatus === 'script_failed' && manifest) {
        // The stage validates its own inputs and names its own reason (TD8).
        // Before that, `validateManifestAssets` lived in `writeAllScripts` only,
        // so a retry skipped it and recorded the 'Retry failed' fallback instead
        // of the 'Asset validation failed' structural signature.
        const outcome = await writeScript(product, manifest);
        success = outcome.ok;
        if (!outcome.ok) {
          failureError = outcome.error;
        }
      } else if (manifest && script) {
        // Same for the video stage's `validateInputs` gate (TD8).
        const outcome = await produceVideo(product, script, manifest);
        success = outcome.ok;
        if (!outcome.ok) {
          failureError = outcome.error;
        }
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
      if (shouldRecordFailure(historyBefore, history.length)) {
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

/**
 * The sweep itself: take the lock, select candidates, retry each, report.
 *
 * Exported for the same reason `parseArgs` and `retryProduct` are. Its uncovered
 * half was never the logic — the eligibility rules live in `retry-policy.ts` and
 * the selection in `retry-runner.ts`, both real in the tests — it was the
 * lock-refusal exit, the dry-run short-circuit, the dead-letter listing and the
 * summary arithmetic that counts a dead-letter separately from a plain failure.
 */
export async function main(): Promise<void> {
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
    const { selected: candidates, ffmpegHalted } = selectRetryCandidates({
      eligible: getRetryableProducts(new Date(), overrides),
      statusFilter,
      productFilter,
    });

    if (ffmpegHalted) {
      console.error('[retry] ffmpeg not installed or not in PATH — skipping all video_failed retries. Fix ffmpeg before re-running.');
      appendError({
        timestamp: new Date().toISOString(),
        agent: 'retry',
        message: 'ffmpeg not installed or not in PATH — video_failed retries skipped',
      });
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

/*
 * Run only when this file is the process entry point.
 *
 * It used to call `main()` unconditionally at import time, which is why the
 * largest untested unit in the repo had no test file: importing it to reach
 * `retryProduct` would acquire the pipeline lock, read real state and start
 * retrying products. The guard compares the resolved entry path rather than
 * testing for a bare `import.meta.main`, which Node does not define.
 */
const entry = process.argv[1];
if (entry !== undefined && resolve(entry) === fileURLToPath(import.meta.url)) {
  main();
}
