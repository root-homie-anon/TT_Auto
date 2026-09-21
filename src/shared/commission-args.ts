/**
 * Argument and bulk-entry parsing for the `update-commission` operator entry point.
 *
 * Split out of `scripts/update-commission.ts` for the same reason `metrics-args.ts`
 * was split out of `scripts/update-performance.ts`: the script reads `process.argv`,
 * reads a file, prints and calls `process.exit`, none of which a test can observe
 * without writing the real product queue.
 *
 * **The shipped range guard was `rate < 0 || rate > 1`, which is false for any
 * value that is not a number at all.** `JSON.parse` hands back `any` and the result
 * was cast straight to `BulkEntry[]`, so nothing ever checked the type:
 *   - `{"rate": "abc"}` — both comparisons false, so it passed the guard, was stored
 *     as the string `"abc"`, printed `Set p1 -> NaN%`, and was counted as updated.
 *   - `{"rate": "0.15"}` — passed by string-to-number coercion and was stored as a
 *     *string* in a field typed `number | null`. It even prints a plausible `15.0%`,
 *     so the corruption is invisible until something does arithmetic on it.
 *   - A missing `rate` key stored `undefined`, which `JSON.stringify` then drops, so
 *     the field silently disappeared from the queue entry.
 *
 * A commission rate decides what the operator is paid, so a rate that is quietly
 * wrong is worse than a run that refuses to start. Every branch here rejects input
 * it cannot honour, and the caller validates a whole `--file` payload before it
 * writes any of it.
 */

/** The update-commission command's parsed intent. */
export type ParsedCommissionArgs =
  | { kind: 'usage' }
  | { kind: 'bulk'; filePath: string }
  | { kind: 'single'; productId: string; rate: number }
  | { kind: 'error'; message: string };

/** One validated bulk entry, or the reason it was rejected. */
export type ParsedCommissionEntry =
  | { ok: true; productId: string; rate: number }
  | { ok: false; message: string };

/** A validated rate, or the reason it was rejected. */
export type ParsedRate = { ok: true; rate: number } | { ok: false; message: string };

/**
 * A rate is a decimal share of a sale, so it is finite and within [0, 1].
 *
 * Booleans are rejected explicitly: `true < 0` and `true > 1` are both false, so a
 * bare range check would accept `true` and store it as a rate of one.
 */
export function parseRate(value: unknown): ParsedRate {
  if (typeof value !== 'number') {
    return { ok: false, message: `rate must be a number, got ${describe(value)}` };
  }
  if (!Number.isFinite(value)) {
    return { ok: false, message: `rate must be a finite number, got ${describe(value)}` };
  }
  if (value < 0 || value > 1) {
    return { ok: false, message: `rate ${value} is out of range — must be between 0 and 1` };
  }
  return { ok: true, rate: value };
}

/** Parse one entry of a `--file` payload. `position` is its index, for the message. */
export function parseCommissionEntry(entry: unknown, position: number): ParsedCommissionEntry {
  const at = `entry ${position + 1}`;

  if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
    return { ok: false, message: `${at}: expected an object, got ${describe(entry)}` };
  }

  const record = entry as Record<string, unknown>;
  const productId = record['productId'];
  if (typeof productId !== 'string' || productId.trim() === '') {
    return { ok: false, message: `${at}: productId must be a non-empty string, got ${describe(productId)}` };
  }

  if (!('rate' in record)) {
    return { ok: false, message: `${at} (${productId}): missing rate` };
  }

  const rate = parseRate(record['rate']);
  if (!rate.ok) {
    return { ok: false, message: `${at} (${productId}): ${rate.message}` };
  }

  return { ok: true, productId, rate: rate.rate };
}

/** Parse `process.argv.slice(2)` into the command's intent. */
export function parseCommissionArgs(argv: readonly string[]): ParsedCommissionArgs {
  if (argv.length === 0) {
    return { kind: 'usage' };
  }

  if (argv[0] === '--file') {
    const filePath = argv[1];
    if (filePath === undefined || filePath.trim() === '') {
      return { kind: 'error', message: '--file needs a path' };
    }
    return { kind: 'bulk', filePath };
  }

  const productId = argv[0]!;
  const raw = argv[1];
  if (raw === undefined) {
    return { kind: 'error', message: `no rate given for ${productId} (e.g., 0.15 for 15%)` };
  }

  // parseFloat would accept "0.15abc" and silently keep the 0.15. Number() does
  // not, and a rate typed with a typo is exactly the input worth refusing.
  const rate = parseRate(Number(raw.trim() === '' ? NaN : raw));
  if (!rate.ok) {
    return { kind: 'error', message: `${productId}: ${rate.message.replace('got NaN', `got ${JSON.stringify(raw)}`)}` };
  }

  return { kind: 'single', productId, rate: rate.rate };
}

function describe(value: unknown): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'an array';
  if (typeof value === 'string') return JSON.stringify(value);
  if (typeof value === 'object') return 'an object';
  return String(value);
}
