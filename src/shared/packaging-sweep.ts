/**
 * The decision `scripts/run-pipeline.ts` Step 5 makes about which `video_ready`
 * products get packaged.
 *
 * It lives here for the same reason `retry-runner.ts` does: `run-pipeline.ts`
 * calls `main()` at module scope, so nothing inside it can be imported without
 * running the whole pipeline, and all 276 lines report 0% coverage.
 *
 * The decision is worth separating on its own merits. `buildPostingPackage`
 * answers `null` to three different questions — "the weekly posting limit is
 * reached", "this product's video file is missing" and "this product's video
 * file is empty" — and only the first is a reason to stop packaging the *other*
 * products. The caller cannot tell them apart from the return value, so the
 * sweep asks about the run-wide condition itself and treats every other `null`
 * as this product's problem alone.
 */

import type { QueuedProduct, VideoQueueItem } from './types.js';

/** Why a product in the `video_ready` set did not end up packaged. */
export interface PackagingSkip {
  readonly productId: string;
  readonly productName: string;
}

export interface PackagingSweepResult {
  /** How many products were packaged. */
  readonly packagedCount: number;
  /** Products whose own packaging failed; the sweep carried on past each. */
  readonly skipped: PackagingSkip[];
  /**
   * True when the weekly posting limit stopped the sweep. Products after the
   * stop are neither packaged nor skipped — they are simply still waiting, and
   * the caller is expected to say so rather than report them as failures.
   */
  readonly stoppedAtLimit: boolean;
  /** Products never reached because the limit stopped the sweep first. */
  readonly held: PackagingSkip[];
}

export interface PackagingSweepInput {
  /** The `video_ready` products, in queue order. */
  readonly products: readonly QueuedProduct[];
  /** The run-wide stop condition, asked once per product before packaging it. */
  readonly isAtLimit: () => boolean;
  /** Packages one product, answering `null` if that product could not be packaged. */
  readonly packageOne: (product: QueuedProduct) => VideoQueueItem | null;
}

function describe(product: QueuedProduct): PackagingSkip {
  return { productId: product.id, productName: product.productName };
}

/**
 * Packages every product it can, and stops only for the one condition that
 * applies to the whole run.
 *
 * The limit is re-checked before each product rather than once up front,
 * because `packageOne` posts into the same weekly window it is measured
 * against — a sweep that starts under the limit can reach it partway through.
 */
export function runPackagingSweep({
  products,
  isAtLimit,
  packageOne,
}: PackagingSweepInput): PackagingSweepResult {
  const skipped: PackagingSkip[] = [];
  let packagedCount = 0;

  for (let index = 0; index < products.length; index++) {
    const product = products[index]!;

    if (isAtLimit()) {
      return {
        packagedCount,
        skipped,
        stoppedAtLimit: true,
        held: products.slice(index).map(describe),
      };
    }

    if (packageOne(product) === null) {
      skipped.push(describe(product));
      continue;
    }

    packagedCount++;
  }

  return { packagedCount, skipped, stoppedAtLimit: false, held: [] };
}
