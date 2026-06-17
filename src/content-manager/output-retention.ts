/**
 * Pure output-retention logic for the dated `output/<YYYY-MM-DD>/` batch
 * folders (TD1). The pipeline writes one folder per run day
 * (`scripts/run-pipeline.ts` → `output/<today>/…`), so the directory grows
 * without bound. This module decides *which* dated folders have aged out of
 * the retention window; `scripts/clean-output.ts` is the thin fs shell that
 * deletes them.
 *
 * Extracted and unit-tested for the same reason as `posting-window.ts`: the
 * 'is this folder old enough to delete?' decision is load-bearing — it removes
 * files — and must be pinned independently of any filesystem.
 *
 * **Semantics:** a folder is stale when it is *older than* `retentionDays`
 * whole calendar days before `now` — i.e. age-in-days `> retentionDays`. The
 * boundary is strict: with a 30-day window the folder dated exactly 30 days
 * ago is kept, 31 days ago is deleted. Comparison is by calendar date (folder
 * names carry no time component) in UTC, so the same instant maps to one
 * verdict regardless of the host timezone or a DST transition in the window.
 *
 * Only `YYYY-MM-DD` folders are ever candidates. Anything else — the current
 * `output/ready/` working folder, `.DS_Store`, a malformed date like
 * `2026-02-30` — is never returned, so a non-dated sibling can never be swept.
 */

export const DEFAULT_OUTPUT_RETENTION_DAYS = 30;

/** The `YYYY-MM-DD` naming the pipeline uses for per-run output folders. */
export const OUTPUT_DATE_DIR_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

const MS_PER_DAY = 24 * 60 * 60 * 1000;

/** True when `name` is shaped like a dated output folder (`YYYY-MM-DD`). */
export function isDatedOutputDir(name: string): boolean {
  return OUTPUT_DATE_DIR_PATTERN.test(name);
}

/**
 * Parses a `YYYY-MM-DD` folder name to its UTC-midnight {@link Date}, or
 * `null` when the name is not a dated folder or names an impossible calendar
 * date (e.g. `2026-02-30`, which `Date` would silently roll into March).
 */
export function parseDatedDir(name: string): Date | null {
  if (!isDatedOutputDir(name)) return null;
  const [yearPart, monthPart, dayPart] = name.split('-');
  const year = Number(yearPart);
  const month = Number(monthPart);
  const day = Number(dayPart);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return null;
  }
  return date;
}

function utcMidnightMs(date: Date): number {
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
}

/**
 * Returns the dated folder names from `names` that have aged past the
 * retention window — older than `retentionDays` whole days before `now`
 * (strict boundary). Input order is preserved. Non-dated and malformed names
 * are ignored (never swept), and a future-dated folder is always kept.
 *
 * Throws {@link RangeError} on a negative or non-finite `retentionDays` so a
 * missing/garbage config value can never collapse to 'delete everything'.
 */
export function staleOutputDirs(
  names: string[],
  now: Date,
  retentionDays: number = DEFAULT_OUTPUT_RETENTION_DAYS,
): string[] {
  if (!Number.isFinite(retentionDays) || retentionDays < 0) {
    throw new RangeError(
      `retentionDays must be a non-negative finite number, got ${retentionDays}`,
    );
  }
  const nowMidnight = utcMidnightMs(now);
  return names.filter((name) => {
    const date = parseDatedDir(name);
    if (date === null) return false;
    const ageDays = Math.round(
      (nowMidnight - utcMidnightMs(date)) / MS_PER_DAY,
    );
    return ageDays > retentionDays;
  });
}
