export type ProductCategory =
  | 'supplements'
  | 'fitness-tools'
  | 'recovery'
  | 'sleep-wellness'
  | 'weight-management'
  | 'general-health';

export type ProductStatus =
  | 'queued'
  | 'assets_ready'
  | 'assets_failed'
  | 'script_ready'
  | 'script_failed'
  | 'video_ready'
  | 'video_failed'
  | 'post_ready'
  | 'posted'
  | 'dead_letter';

export type VideoFormat =
  | 'voiceover'
  | 'demo'
  | 'hook-text'
  | 'voiceover-before-after';

export interface TextOverlay {
  text: string;
  startSecond: number;
  endSecond: number;
}

export interface ProductScript {
  productId: string;
  format: VideoFormat;
  durationTargetSeconds: number;
  hook: {
    text: string;
    displaySeconds: number;
  };
  voiceover: string;
  overlays: TextOverlay[];
  caption: string;
  hashtags: string[];
  writtenAt: string;
}

/**
 * Every provider that may appear in a manifest.
 *
 * This list and the video generator registry (`video-producer/index.ts`) do
 * **not** name the same set, and this comment used to claim they did. The
 * registry holds one generator, `ffmpeg-slideshow`; `kling` and `runway` are
 * declared here and implemented nowhere. The containment runs one way:
 *
 *   registry ⊆ GENERATION_METHODS
 *
 * and only that way is enforced — `resolveGeneratorSelection` rejects a
 * registered generator missing from this list, so registering one without
 * adding it here still fails loudly before anything renders. That is the
 * direction that protects the manifest, and it is the direction the casts at
 * `video-producer/index.ts` rely on.
 *
 * The other direction is deliberately unenforced: a name here that nothing
 * implements is a planned provider, not drift. It is also, exactly, the shape
 * of the `kling` incident — `config.json` advertising an integration that does
 * not exist — so the thing that actually guards against it is not this list
 * but `selectGenerator`, which resolves the configured slug against the
 * registry and nothing else. `isGenerationMethod` must never be used to
 * validate a config slug: it returns true for `kling`.
 *
 * `config-contract.test.ts` pins the shipped `config.json` against the real
 * registry so that mistake fails a test rather than a pipeline run.
 */
export const GENERATION_METHODS = ['ffmpeg-slideshow', 'kling', 'runway'] as const;

export type GenerationMethod = (typeof GENERATION_METHODS)[number];

export function isGenerationMethod(value: string): value is GenerationMethod {
  return (GENERATION_METHODS as readonly string[]).includes(value);
}

export interface VideoResult {
  productId: string;
  videoPath: string;
  thumbnailPath: string;
  durationSeconds: number;
  format: VideoFormat;
  generationMethod: GenerationMethod;
  producedAt: string;
  /**
   * The second arm of an A/B sample (D3d), when this product drew one. Present
   * only on sampled products, and never the file that ships — the poster reads
   * `videoPath`. It is here so a human comparing the two knows which generator
   * made which file.
   */
  alternate?: {
    videoPath: string;
    thumbnailPath: string;
    generationMethod: GenerationMethod;
  };
}

export interface ScoreBreakdown {
  salesVelocity: number;
  shopPerformance: number;
  videoEngagement: number;
  assetAvailability: number;
}

export interface QueuedProduct {
  id: string;
  productName: string;
  productUrl: string;
  tiktokShopId: string;
  category: ProductCategory;
  commissionRate: number | null;
  shopPerformanceScore: number;
  score: number;
  scoreBreakdown: ScoreBreakdown;
  researchedAt: string;
  status: ProductStatus;
  soldCount: number;
  price: string;
  rating: number;
  reviewCount: number;
  sellerName: string;
  imageUrl: string;
  retryCount?: number;
  lastRetryAt?: string;
  failHistory?: FailRecord[];
}

export interface FailRecord {
  status: ProductStatus;
  error: string;
  timestamp: string;
  attempt: number;
}

export interface AssetManifest {
  productId: string;
  productName: string;
  productUrl: string;
  sellerName: string;
  price: string;
  commissionRate: number | null;
  description: string;
  keyBenefits: string[];
  ingredientsOrSpecs: string[];
  topReviews: ReviewData[];
  images: string[];
  hasVideo: boolean;
  videoPath: string;
  assetQualityScore: number;
  collectedAt: string;
}

export interface ReviewData {
  rating: number;
  text: string;
  reviewerName: string;
  isVerified: boolean;
}

export interface VideoQueueItem {
  productId: string;
  productName: string;
  videoPath: string;
  caption: string;
  hashtags: string[];
  productLink: string;
  suggestedPostTime: string;
  status: 'post_ready';
  queuedAt: string;
}

export interface PostedVideo {
  productId: string;
  productName: string;
  postedAt: string;
  tiktokVideoUrl: string;
  caption: string;
  performance: VideoPerformance;
}

export interface VideoPerformance {
  views: number;
  likes: number;
  comments: number;
  shares: number;
  clicks: number;
  conversions: number;
  commissionEarned: number;
}

export interface AnalystSignals {
  updatedAt: string;
  highPerformingCategories: ProductCategory[];
  avoidCategories: ProductCategory[];
  winningFormats: string[];
  winningHookPatterns: string[];
  minCommissionRateThreshold: number;
  /**
   * Number of posted videos with non-zero views that contributed to this
   * signal computation. Used by the researcher's freshness predicate — signals
   * with contributingVideoCount < 3 are treated as stale and ignored.
   * Written by generateSignals() at signal-generation time.
   */
  contributingVideoCount: number;
  notes: string;
}

export type PipelineStage =
  | 'research'
  | 'assets'
  | 'script'
  | 'video'
  | 'package'
  | 'analyst'
  | 'done'
  | 'failed';

export interface LastRun {
  /** Stable id for this pipeline run; the auto-post gate matches its approval against it. */
  runId?: string;
  timestamp: string;
  productsFound: number;
  videosProduced: number;
  errors: string[];
  currentStage: PipelineStage;
  stageStartedAt: string;
}

export interface PipelineError {
  timestamp: string;
  agent: string;
  level?: 'info' | 'warn' | 'error';
  message: string;
  productId?: string;
  details?: string;
}

export interface ResearchLogEntry {
  productName: string;
  tiktokShopId: string;
  score: number;
  scoreBreakdown: ScoreBreakdown;
  accepted: boolean;
  rejectReason?: string;
  researchedAt: string;
  /** Pre-adjustment score when analyst signals were applied. Present only when
   *  signals were fresh and the score was adjusted. Allows operators to see the
   *  delta from signal adjustments vs the raw static-weight score. */
  baseScoreBeforeSignals?: number;
}
