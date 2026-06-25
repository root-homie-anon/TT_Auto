/**
 * Pure posting-package text builders.
 *
 * Extracted verbatim from content-manager's `buildPostingPackage` so the caption,
 * hashtag, and posting-notes composition is pinned independently of the filesystem,
 * config, and the wall clock (same convention as `posting-schedule.ts`,
 * `posting-window.ts`, `output-retention.ts`, and `analyst/metrics.ts`). The fs shell
 * keeps ownership of file writes and locale/timezone formatting; everything here is a
 * deterministic function of its inputs.
 */

/** Leading hashtags, emitted before the category tag on every caption. */
const LEADING_HASHTAGS = ['#tiktokshop', '#healthiswealth'] as const;

/** Trailing hashtags, emitted after the category tag on every caption. */
const TRAILING_HASHTAGS = [
  '#healthfinds',
  '#tiktokmademebuyit',
  '#wellness',
] as const;

/** Affiliate-link call-to-action inserted into captions once the pilot phase ends. */
const AFFILIATE_CTA = '🔗 Link in bio or search TikTok Shop';

/**
 * Builds the hashtag list for a product.
 *
 * Order is load-bearing — it is preserved 1:1 with the original inline array: the two
 * {@link LEADING_HASHTAGS}, then the category tag with hyphens stripped (`sleep-wellness`
 * → `#sleepwellness`), then the three {@link TRAILING_HASHTAGS}.
 */
export function buildHashtags(category: string): string[] {
  return [
    ...LEADING_HASHTAGS,
    `#${category.replace(/-/g, '')}`,
    ...TRAILING_HASHTAGS,
  ];
}

/**
 * Builds the caption text.
 *
 * The affiliate CTA block is only present once affiliate access is live; during the
 * pilot phase the caption is just the product name followed by the hashtags. Faithful
 * 1:1 to the original `hasAffiliateAccess ? … : …` template.
 */
export function buildCaption(
  productName: string,
  hashtags: string[],
  hasAffiliateAccess: boolean,
): string {
  const tagLine = hashtags.join(' ');
  return hasAffiliateAccess
    ? `${productName}\n\n${AFFILIATE_CTA}\n\n${tagLine}`
    : `${productName}\n\n${tagLine}`;
}

/** Inputs for {@link buildPostingNotes}. */
export interface PostingNotesInput {
  productName: string;
  category: string;
  score: number;
  shopPerformanceScore: number;
  /**
   * The suggested post time, already formatted for display by the caller (the fs shell
   * applies `toLocaleString()` so host locale/timezone stays out of this pure builder).
   */
  suggestedPostTimeLabel: string;
  hasAffiliateAccess: boolean;
}

/**
 * Builds the `posting-notes.txt` body — the operator checklist that ships next to each
 * packaged video. The affiliate-link checklist line flips between an action item and a
 * "no link, pilot phase" reminder depending on access, faithful 1:1 to the original.
 */
export function buildPostingNotes(input: PostingNotesInput): string {
  const affiliateChecklistItem = input.hasAffiliateAccess
    ? '- [ ] Add TikTok Shop product link'
    : '- [ ] NO affiliate link (pilot phase — building subscribers)';

  return [
    `Product: ${input.productName}`,
    `Category: ${input.category}`,
    `Score: ${input.score}`,
    `Suggested post time: ${input.suggestedPostTimeLabel}`,
    `Shop performance: ${input.shopPerformanceScore}%`,
    '',
    'Posting checklist:',
    affiliateChecklistItem,
    '- [ ] Verify video plays correctly',
    '- [ ] Copy caption from caption.txt',
    '- [ ] Post at suggested time for best reach',
  ].join('\n');
}
