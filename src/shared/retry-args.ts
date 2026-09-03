import { RETRYABLE_STATUSES, type FailedStatus, type RetryConfigOverrides } from './retry-policy.js';

/**
 * Argument parsing for the `npm run retry` operator entry point.
 *
 * Split out of `scripts/run-retry.ts` so the decisions are testable: the script
 * itself reads `process.argv`, prints, and calls `process.exit`, none of which a
 * test can observe without running the retry sweep for real. This module is the
 * same extraction `output-retention.ts` and `posting-window.ts` are — the pure
 * half of an operator command, lifted out of the shell that performs it.
 *
 * **Every branch here refuses input it cannot honour rather than proceeding on a
 * guess.** The retry sweep is a recovery tool an operator reaches for when the
 * pipeline is already wrong; a flag that quietly does nothing sends them looking
 * for a second fault that does not exist. `--max-attempts` already worked this
 * way (a non-numeric value used to sail through as `NaN`, silently removing the
 * cap); the other flags did not, and now do.
 */

/** The retry command's parsed intent. */
export type ParsedRetryArgs =
  | {
      kind: 'run';
      /** Restrict to one failed stage, or `null` for every eligible product. */
      statusFilter: FailedStatus | null;
      /** Restrict to one product by `tiktokShopId` or `id`, or `null` for all. */
      productFilter: string | null;
      /** Per-stage cap from `--max-attempts`, or `undefined` to leave config/defaults alone. */
      cliOverrides: RetryConfigOverrides | undefined;
      /** Report what would be retried and stop. */
      dryRun: boolean;
    }
  | { kind: 'help' }
  | { kind: 'error'; message: string };

/** Flags that consume the following argument as their value. */
const VALUE_FLAGS = ['--status', '--product', '--max-attempts'] as const;

/** Flags that stand alone. */
const BARE_FLAGS = ['--dry-run', '--help', '-h'] as const;

/**
 * Parse the arguments after `npm run retry --`.
 *
 * @param argv Arguments only — the caller passes `process.argv.slice(2)`.
 */
export function parseRetryArgs(argv: readonly string[]): ParsedRetryArgs {
  let statusFilter: FailedStatus | null = null;
  let productFilter: string | null = null;
  let cliOverrides: RetryConfigOverrides | undefined;
  let dryRun = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;

    if (arg === '--help' || arg === '-h') return { kind: 'help' };

    if (arg === '--dry-run') {
      dryRun = true;
      continue;
    }

    if (!isValueFlag(arg)) {
      // Silently ignoring an unrecognised flag is how `--dryrun` retries the whole
      // queue for real while the operator believes they asked for a preview.
      return { kind: 'error', message: `Unknown argument "${arg}". Run with --help for usage.` };
    }

    const raw = argv[i + 1];
    // A value flag in last position used to be skipped entirely, so `--status` with a
    // forgotten value ran an unfiltered sweep. A following flag is not a value either.
    if (raw === undefined || isFlag(raw)) {
      return { kind: 'error', message: `${arg} requires a value.` };
    }
    i++;

    if (arg === '--status') {
      // The filter is compared against `product.status`, so an unrecognised value
      // matches nothing and reports "No failed products to retry" — identical to a
      // healthy queue. Only the three retryable statuses can ever match.
      if (!isRetryableStatusName(raw)) {
        return {
          kind: 'error',
          message: `--status must be one of ${RETRYABLE_STATUSES.join(', ')}, got "${raw}".`,
        };
      }
      statusFilter = raw;
    } else if (arg === '--product') {
      productFilter = raw;
    } else {
      const maxAttempts = Number(raw);
      if (!Number.isInteger(maxAttempts) || maxAttempts < 1) {
        return {
          kind: 'error',
          message: `--max-attempts must be a positive integer, got "${raw}".`,
        };
      }
      cliOverrides = {
        maxAttempts: { assets: maxAttempts, script: maxAttempts, video: maxAttempts },
      };
    }
  }

  return { kind: 'run', statusFilter, productFilter, cliOverrides, dryRun };
}

function isFlag(value: string): boolean {
  return value.startsWith('-');
}

function isValueFlag(value: string): value is (typeof VALUE_FLAGS)[number] {
  return (VALUE_FLAGS as readonly string[]).includes(value);
}

function isRetryableStatusName(value: string): value is FailedStatus {
  return (RETRYABLE_STATUSES as readonly string[]).includes(value);
}

/** Usage text for `--help`, kept beside the parser it documents so they cannot drift. */
export const RETRY_USAGE_LINES: readonly string[] = [
  'Retry failed products in the pipeline, per docs/architecture/retry-policy.md.',
  '',
  'Usage:',
  '  npm run retry                            # retry every eligible failed product',
  `  npm run retry -- --status ${RETRYABLE_STATUSES[0]}  # retry only asset failures`,
  '  npm run retry -- --product <id>          # retry a specific product',
  '  npm run retry -- --dry-run               # show what would be retried',
  '  npm run retry -- --max-attempts 5        # per-stage cap for all three stages',
  '',
  `  --status accepts: ${RETRYABLE_STATUSES.join(', ')}`,
  `  bare flags: ${BARE_FLAGS.join(', ')}`,
  '',
  'Eligibility (per-stage caps, cooldowns and structural-failure filters) comes',
  'from the policy table; defaults are assets 3/30m, script 3/5m, video 2/60m.',
  'config.json retry.{maxAttempts,cooldownMinutes}.{assets,script,video} override',
  'those defaults; --max-attempts overrides both, for all three stages.',
];
