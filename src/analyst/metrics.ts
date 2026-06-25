import type { ProductCategory, VideoPerformance } from '../shared/types.js';

/**
 * Pure analyst decision logic, extracted from `analyst/index.ts` so the metric
 * math, category inference, and category-classification thresholds can be pinned
 * independently of the `state/` JSON I/O and console reporting around them.
 *
 * Same convention as `content-manager/posting-window.ts` and `shared/retry-policy.ts`:
 * the load-bearing decision is a pure function with named constants; the orchestration
 * shell stays a thin, untested caller.
 */

export interface VideoMetrics {
  engagementRate: number;
  clickThroughRate: number;
  conversionRate: number;
  revenuePerView: number;
}

/**
 * Per-video rate metrics derived from raw counters.
 *
 * Division-by-zero is guarded the way the live pipeline needs it: a video with zero
 * views yields `0` for every view-normalised rate (treating `views` as 1 only as the
 * denominator — a zero-view video has zero likes/clicks/revenue in practice, so the
 * quotient is 0), and conversion rate is 0 when there were no clicks (never `NaN`).
 */
export function calculateMetrics(perf: VideoPerformance): VideoMetrics {
  const views = perf.views || 1; // avoid division by zero

  return {
    engagementRate: (perf.likes + perf.comments + perf.shares) / views,
    clickThroughRate: perf.clicks / views,
    conversionRate: perf.clicks > 0 ? perf.conversions / perf.clicks : 0,
    revenuePerView: perf.commissionEarned / views,
  };
}

/** Fallback category when no keyword matches. */
export const DEFAULT_CATEGORY: ProductCategory = 'general-health';

/**
 * Keyword ladder for inferring a product category from its name. Order is
 * significant — the FIRST matching row wins — so overlapping keywords resolve by
 * position, not specificity. Notable consequences a reviewer should keep in mind:
 *   - "sleep tracker"  → fitness-tools  (`tracker` is checked before `sleep`)
 *   - "weight blanket" → weight-management (`weight` before `blanket`)
 * This preserves the exact precedence of the original inline if/else-if chain.
 */
const CATEGORY_PATTERNS: ReadonlyArray<{ category: ProductCategory; pattern: RegExp }> = [
  { category: 'supplements', pattern: /vitamin|supplement|collagen|protein|probiotic|magnesium/ },
  { category: 'fitness-tools', pattern: /band|tracker|mat|roller|kettlebell|grip/ },
  { category: 'recovery', pattern: /massag|compress|brace|tens|stretch|posture/ },
  { category: 'sleep-wellness', pattern: /sleep|melatonin|blanket|mask|noise|pillow/ },
  { category: 'weight-management', pattern: /weight|fat|meal|scale|waist|fiber|detox/ },
];

/**
 * Infers a [ProductCategory] from a product name via the [CATEGORY_PATTERNS] keyword
 * ladder (case-insensitive), falling back to [DEFAULT_CATEGORY] when nothing matches.
 */
export function inferCategory(productName: string): ProductCategory {
  const name = productName.toLowerCase();
  for (const { category, pattern } of CATEGORY_PATTERNS) {
    if (pattern.test(name)) {
      return category;
    }
  }
  return DEFAULT_CATEGORY;
}

export interface CategoryEngagement {
  category: ProductCategory;
  avgEngagement: number;
}

export interface CategoryClassification {
  highPerforming: ProductCategory[];
  avoid: ProductCategory[];
}

/** A category beats this multiple of the median to count as high-performing. */
export const HIGH_PERFORMER_MEDIAN_MULTIPLIER = 1.2;
/** A category below this multiple of the median is flagged as one to avoid. */
export const AVOID_MEDIAN_MULTIPLIER = 0.5;

/**
 * Splits categories into high-performing and avoid buckets relative to the median
 * average-engagement across the set.
 *
 * The median is taken at index `floor(n/2)` of the engagement-descending order (the
 * lower of the two middle values for an even count) — preserving the original inline
 * behaviour exactly. High-performing = strictly above `median * 1.2`; avoid = strictly
 * below `median * 0.5`. An empty input yields two empty buckets.
 */
export function classifyCategoriesByEngagement(
  scores: ReadonlyArray<CategoryEngagement>,
): CategoryClassification {
  if (scores.length === 0) {
    return { highPerforming: [], avoid: [] };
  }

  const descending = [...scores].sort((a, b) => b.avgEngagement - a.avgEngagement);
  const median = descending[Math.floor(descending.length / 2)]!.avgEngagement;

  return {
    highPerforming: descending
      .filter((c) => c.avgEngagement > median * HIGH_PERFORMER_MEDIAN_MULTIPLIER)
      .map((c) => c.category),
    avoid: descending
      .filter((c) => c.avgEngagement < median * AVOID_MEDIAN_MULTIPLIER)
      .map((c) => c.category),
  };
}
