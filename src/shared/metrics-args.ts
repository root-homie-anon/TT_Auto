import type { VideoPerformance } from './types.js';

/**
 * Argument and bulk-entry parsing for the `npm run update-perf` operator entry point.
 *
 * Split out of `scripts/update-performance.ts` for the same reason `retry-args.ts`
 * was split out of `scripts/run-retry.ts`: the script reads `process.argv`, reads a
 * file, prints and calls `process.exit`, none of which a test can observe without
 * writing the real posted log.
 *
 * **Every branch here refuses input it cannot honour rather than proceeding on a
 * guess.** Performance figures are typed by hand from a TikTok dashboard, and
 * `analyzePerformance` only ever looks at videos whose `views` is above zero — so a
 * metric that is quietly dropped does not just lose one number, it keeps the whole
 * video out of every ranking while the command reports success. The shipped parser
 * dropped input in three ways, all of them silent:
 *   - `--views abc --likes 50` recorded likes, dropped views, printed "Updated".
 *   - A bulk entry keyed `"view"` instead of `"views"` wrote `view` into the record
 *     as a new field and left `views` at zero.
 *   - Every non-`productId` key was spread into the performance object unchecked,
 *     so strings, negatives and stray keys like `productName` landed in a record
 *     typed as seven numbers.
 */

/** Metric flags accepted in single-product mode, mapped to the field each sets. */
export const METRIC_FLAGS: Readonly<Record<string, keyof VideoPerformance>> = {
  '--views': 'views',
  '--likes': 'likes',
  '--comments': 'comments',
  '--shares': 'shares',
  '--clicks': 'clicks',
  '--conversions': 'conversions',
  '--commission': 'commissionEarned',
};

/** Every field of `VideoPerformance`, and so every key a bulk entry may carry. */
export const METRIC_KEYS: readonly (keyof VideoPerformance)[] = [
  'views',
  'likes',
  'comments',
  'shares',
  'clicks',
  'conversions',
  'commissionEarned',
];

/**
 * Metrics that count events and so cannot be fractional. `commissionEarned` is
 * currency and is deliberately absent.
 */
const COUNT_KEYS: readonly (keyof VideoPerformance)[] = [
  'views',
  'likes',
  'comments',
  'shares',
  'clicks',
  'conversions',
];

/** The update-performance command's parsed intent. */
export type ParsedMetricsArgs =
  | { kind: 'usage' }
  | { kind: 'bulk'; filePath: string }
  | { kind: 'single'; productId: string; metrics: Partial<VideoPerformance> }
  | { kind: 'error'; message: string };

/** One validated bulk entry, or the reason it was rejected. */
export type ParsedMetricEntry =
  | { ok: true; productId: string; metrics: Partial<VideoPerformance> }
  | { ok: false; message: string };

/**
 * Parse the arguments after `npm run update-perf --`.
 *
 * @param argv Arguments only — the caller passes `process.argv.slice(2)`.
 */
export function parseMetricsArgs(argv: readonly string[]): ParsedMetricsArgs {
  if (argv.length === 0) return { kind: 'usage' };

  const first = argv[0]!;

  if (first === '--help' || first === '-h') return { kind: 'usage' };

  if (first === '--file') {
    const filePath = argv[1];
    if (filePath === undefined || isFlag(filePath)) {
      return { kind: 'error', message: '--file requires a path.' };
    }
    if (argv.length > 2) {
      return {
        kind: 'error',
        message: `--file takes a single path; unexpected argument "${argv[2]!}".`,
      };
    }
    return { kind: 'bulk', filePath };
  }

  if (isFlag(first)) {
    return {
      kind: 'error',
      message: `Expected a product id before the metric flags, got "${first}".`,
    };
  }

  const metrics: Partial<VideoPerformance> = {};
  const rest = argv.slice(1);

  for (let i = 0; i < rest.length; i++) {
    const flag = rest[i]!;
    const key = METRIC_FLAGS[flag];
    if (key === undefined) {
      // `--view 900` used to be skipped in silence, which reads exactly like a
      // successful update of a metric that was never touched.
      return {
        kind: 'error',
        message: `Unknown flag "${flag}". Accepted flags: ${Object.keys(METRIC_FLAGS).join(', ')}.`,
      };
    }

    const raw = rest[i + 1];
    if (raw === undefined || isFlag(raw)) {
      return { kind: 'error', message: `${flag} requires a value.` };
    }
    i++;

    const value = parseMetricValue(key, raw);
    if (!value.ok) return { kind: 'error', message: value.message };
    metrics[key] = value.value;
  }

  if (Object.keys(metrics).length === 0) {
    return {
      kind: 'error',
      message: `No metrics provided. Use flags like ${Object.keys(METRIC_FLAGS).slice(0, 2).join(' 1000 ')} 50.`,
    };
  }

  return { kind: 'single', productId: first, metrics };
}

/**
 * Validate one entry of a `--file` payload.
 *
 * @param entry  The raw parsed JSON value, which is trusted for nothing.
 * @param position Zero-based index in the file, used only to locate the entry in
 *   an error message.
 */
export function parseMetricEntry(entry: unknown, position: number): ParsedMetricEntry {
  const at = `entry ${position + 1}`;

  if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
    return { ok: false, message: `${at}: expected an object, got ${describe(entry)}.` };
  }

  const record = entry as Record<string, unknown>;
  const productId = record['productId'];

  if (typeof productId !== 'string' || productId.trim() === '') {
    return { ok: false, message: `${at}: productId must be a non-empty string.` };
  }

  const metrics: Partial<VideoPerformance> = {};

  for (const [key, raw] of Object.entries(record)) {
    if (key === 'productId') continue;

    if (!isMetricKey(key)) {
      // The typo this exists for: `"view": 5000` used to be written into the
      // record verbatim while `views` stayed at zero.
      return {
        ok: false,
        message: `${at} (${productId}): unknown field "${key}". Accepted fields: ${METRIC_KEYS.join(', ')}.`,
      };
    }

    const value = parseMetricValue(key, raw);
    if (!value.ok) return { ok: false, message: `${at} (${productId}): ${value.message}` };
    metrics[key] = value.value;
  }

  if (Object.keys(metrics).length === 0) {
    return { ok: false, message: `${at} (${productId}): no metrics to apply.` };
  }

  return { ok: true, productId, metrics };
}

/**
 * Coerce and range-check a single metric value from either input surface.
 *
 * Accepts a number, or a string when it parses cleanly — a JSON file typed by
 * hand routinely quotes its numbers, and rejecting `"1200"` outright would fail
 * a file whose intent is unambiguous. What it will not do is keep the string.
 */
export function parseMetricValue(
  key: keyof VideoPerformance,
  raw: unknown,
): { ok: true; value: number } | { ok: false; message: string } {
  const value = typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : raw;

  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return { ok: false, message: `${key} must be a number, got ${describe(raw)}.` };
  }
  if (value < 0) {
    return { ok: false, message: `${key} must not be negative, got ${value}.` };
  }
  if (COUNT_KEYS.includes(key) && !Number.isInteger(value)) {
    return { ok: false, message: `${key} counts whole events, got ${value}.` };
  }

  return { ok: true, value };
}

function isFlag(value: string): boolean {
  return value.startsWith('--');
}

function isMetricKey(value: string): value is keyof VideoPerformance {
  return (METRIC_KEYS as readonly string[]).includes(value);
}

function describe(value: unknown): string {
  if (value === null) return 'null';
  if (typeof value === 'string') return JSON.stringify(value);
  if (Array.isArray(value)) return 'an array';
  return typeof value;
}

/** Usage text, kept beside the parser it documents so the two cannot drift. */
export const UPDATE_PERF_USAGE_LINES: readonly string[] = [
  'Update performance metrics for a posted video.',
  '',
  'Usage:',
  '  npm run update-perf -- <product-id> --views 1000 --likes 50 --clicks 10',
  '  npm run update-perf -- --file metrics.json',
  '',
  `  metric flags: ${Object.keys(METRIC_FLAGS).join(', ')}`,
  '',
  'JSON file format:',
  '  [{ "productId": "abc123", "views": 1000, "likes": 50 }]',
  '',
  `  entry fields: productId plus any of ${METRIC_KEYS.join(', ')}`,
  '',
  'Counts must be whole, non-negative numbers; commission may be fractional.',
  'Unknown flags and unknown entry fields are rejected rather than ignored, so a',
  'mistyped metric fails loudly instead of reporting a successful no-op.',
];
