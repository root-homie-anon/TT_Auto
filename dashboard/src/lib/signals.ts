import type { AnalystSignals } from './state-reader';

// ─── Constants ────────────────────────────────────────────────────────────────

const STALENESS_MS = 14 * 24 * 60 * 60 * 1000; // 14 days, matches scorer.ts
const MIN_CONTRIBUTING_VIDEOS = 3;

// ─── Types ────────────────────────────────────────────────────────────────────

export type FreshnessState =
  | { status: 'empty' }
  | { status: 'fresh' }
  | { status: 'stale'; reason: 'age'; daysAgo: number }
  | { status: 'stale'; reason: 'insufficient'; count: number };

export type InfluenceRule =
  | 'commission-floor'
  | 'avoid-categories'
  | 'high-perf-boost';

export interface ActiveInfluence {
  rule: InfluenceRule;
  /** Short effect descriptor shown in the badge — e.g. "gate", "cap · 50", "+10" */
  effect: string;
  /** Human-readable detail about what the rule is doing — e.g. "≥ 15%" */
  detail: string;
  /** Color family driving the dot + badge tint */
  color: 'amber' | 'rose' | 'emerald';
}

// ─── getFreshnessState ────────────────────────────────────────────────────────

/**
 * Derive the freshness state for the signals chip and banner.
 *
 * Mirrors the isSignalsFresh() predicate in src/researcher/scorer.ts exactly
 * so the dashboard and the scorer agree on what "fresh" means. Pure function.
 */
export function getFreshnessState(signals: AnalystSignals | null): FreshnessState {
  if (signals == null) return { status: 'empty' };

  const ageMs = Date.now() - new Date(signals.updatedAt).getTime();
  const count = signals.contributingVideoCount ?? 0;

  // Insufficient sample takes priority over age check — it's the weaker signal
  if (count < MIN_CONTRIBUTING_VIDEOS) {
    return { status: 'stale', reason: 'insufficient', count };
  }

  if (ageMs >= STALENESS_MS) {
    const daysAgo = Math.floor(ageMs / (24 * 60 * 60 * 1000));
    return { status: 'stale', reason: 'age', daysAgo };
  }

  return { status: 'fresh' };
}

// ─── formatLastAnalysisAge ────────────────────────────────────────────────────

/**
 * Human-readable relative age label for the last analysis timestamp.
 *
 * @example
 *   formatLastAnalysisAge(new Date().toISOString()) // "just now"
 *   formatLastAnalysisAge(threeDaysAgo)             // "3 days ago"
 *   formatLastAnalysisAge(seventeenDaysAgo)         // "stale · 17 days ago"
 */
export function formatLastAnalysisAge(updatedAt: string): string {
  const ageMs = Date.now() - new Date(updatedAt).getTime();
  const minutes = Math.floor(ageMs / 60_000);

  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes}m ago`;

  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;

  const days = Math.floor(hours / 24);
  const prefix = days >= 14 ? 'stale · ' : '';
  return `${prefix}${days} day${days === 1 ? '' : 's'} ago`;
}

// ─── getActiveInfluences ──────────────────────────────────────────────────────

/**
 * Derive which of the three scoring rules from signal-weights.md §4 are
 * actively configured in the current signals object.
 *
 * "Active" means the rule has a non-trivial value that will actually affect
 * product scores — not just that the field exists. The freshness check is the
 * caller's responsibility; this function operates on the signals as given.
 *
 * Rules:
 *   §4.1 Commission floor — active when minCommissionRateThreshold > 0
 *   §4.2 Avoid-category cap — active when avoidCategories.length > 0
 *   §4.3 High-perf boost — active when highPerformingCategories.length > 0
 */
export function getActiveInfluences(signals: AnalystSignals): ActiveInfluence[] {
  const influences: ActiveInfluence[] = [];

  // §4.1 — Commission floor gate
  const threshold = signals.minCommissionRateThreshold ?? 0;
  if (threshold > 0) {
    const pct = Math.round(threshold * 100);
    influences.push({
      rule: 'commission-floor',
      effect: 'gate',
      detail: `< ${pct}% filtered out`,
      color: 'amber',
    });
  }

  // §4.2 — Avoid-category cap at 50
  const avoidCats = signals.avoidCategories ?? [];
  if (avoidCats.length > 0) {
    const label = formatCategoryList(avoidCats);
    influences.push({
      rule: 'avoid-categories',
      effect: 'cap · 50',
      detail: label,
      color: 'rose',
    });
  }

  // §4.3 — High-performing-category boost +10
  const highCats = signals.highPerformingCategories ?? [];
  if (highCats.length > 0) {
    const label = formatCategoryList(highCats);
    influences.push({
      rule: 'high-perf-boost',
      effect: '+10',
      detail: label,
      color: 'emerald',
    });
  }

  return influences;
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

/**
 * Formats a category array into a compact readable string, capped at 3 entries.
 *
 * @example
 *   formatCategoryList(['recovery', 'fitness-tools'])
 *   // "recovery, fitness-tools (2)"
 *
 *   formatCategoryList(['a', 'b', 'c', 'd'])
 *   // "a, b, c + 1 more (4)"
 */
export function formatCategoryList(categories: string[]): string {
  const count = categories.length;
  if (count === 0) return '';

  const MAX_VISIBLE = 3;
  const visible = categories.slice(0, MAX_VISIBLE);
  const overflow = count - MAX_VISIBLE;

  const base = visible.join(', ');
  const suffix = overflow > 0 ? ` + ${overflow} more` : '';
  return `${base}${suffix} (${count})`;
}
