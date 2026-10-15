import { readFileSync, existsSync, mkdirSync } from 'fs';
import { resolve } from 'path';
import { getProjectRoot, loadConfig } from '../shared/config.js';
import { readProductQueue, writeProductQueue, appendError } from '../shared/state.js';
import { generateVoiceover } from './tts.js';
import { createSlideshowGenerator } from './slideshow-generator.js';
import {
  DEFAULT_AB_SAMPLE_RATE,
  alternateRequest,
  planAlternate,
} from './ab-sampling.js';
import {
  selectGenerator,
  shouldFallback,
  type GenerationResult,
  type GeneratorSelection,
  type VideoGenerator,
  type VideoRequest,
} from './provider.js';
import { isGenerationMethod } from '../shared/types.js';
import type {
  QueuedProduct,
  AssetManifest,
  ProductScript,
  VideoResult,
  FailRecord,
  GenerationMethod,
} from '../shared/types.js';

const MIN_IMAGES = 2;

/**
 * Every generator the pipeline knows about (D3c). One entry today; the
 * generative provider joins it at D3e without any change to the call sites
 * below — that is the whole point of the seam.
 */
export function buildGeneratorRegistry(): readonly VideoGenerator[] {
  return [createSlideshowGenerator()];
}

/**
 * Resolve `config.video.primaryGenerator` / `.fallbackGenerator` against the
 * registry. Throws on an unknown slug — see `selectGenerator`.
 *
 * Also asserts every registered slug is a manifest-recordable
 * {@link GenerationMethod}. That check belongs here, before a single frame is
 * encoded: the alternative is discovering the drift after a successful render,
 * with a finished file on disk and nowhere valid to record it.
 */
export function resolveGeneratorSelection(): GeneratorSelection {
  const registry = buildGeneratorRegistry();
  for (const generator of registry) {
    if (!isGenerationMethod(generator.name)) {
      throw new Error(
        `Generator "${generator.name}" is registered but is not a GenerationMethod. ` +
          `Add it to GENERATION_METHODS in shared/types.ts.`,
      );
    }
  }
  return selectGenerator(loadConfig().video, registry);
}

/**
 * `video.abSampleRate`, or off when the key is absent (D3d). Read at call time
 * like every other config consumer here, so a hot edit takes effect on the next
 * product rather than the next process.
 */
export function resolveSampleRate(): number {
  return loadConfig().video.abSampleRate ?? DEFAULT_AB_SAMPLE_RATE;
}

function validateInputs(manifest: AssetManifest, script: ProductScript): string | null {
  const existingImages = manifest.images.filter((img) => existsSync(img));
  if (existingImages.length < MIN_IMAGES) {
    return `Only ${existingImages.length} images exist on disk (need ${MIN_IMAGES})`;
  }
  if (!script.hook?.text) {
    return 'Script has no hook text';
  }
  if (!script.overlays || !Array.isArray(script.overlays)) {
    return 'Script has no overlays array';
  }
  return null;
}

function todayDir(): string {
  const date = new Date().toISOString().split('T')[0]!;
  const dir = resolve(getProjectRoot(), 'output', date);
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true });
  }
  return dir;
}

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
 * Run the request through the selected generator, falling back at most one hop.
 *
 * Only `unavailable` and `timeout` fall back (`shouldFallback`) — a `rejected`
 * result is the provider refusing this content, and routing around it publishes
 * exactly what was refused. Single-hop by design: retry is the sweep's job, so a
 * failed fallback ends the attempt rather than walking the registry.
 */
async function generateWith(
  selection: GeneratorSelection,
  request: VideoRequest,
): Promise<{ ok: boolean; producedBy: string }> {
  const primary = await selection.primary.generate(request);
  if (primary.ok) return { ok: true, producedBy: primary.producedBy };

  const failure = primary.failure ?? { kind: 'error' as const };
  if (!selection.fallback || !shouldFallback(failure)) {
    console.error(
      `[video-producer] ${selection.primary.name} failed (${failure.kind}) — not falling back`,
    );
    return { ok: false, producedBy: primary.producedBy };
  }

  console.log(
    `[video-producer] ${selection.primary.name} failed (${failure.kind}) — falling back to ${selection.fallback.name}`,
  );
  const fallback = await selection.fallback.generate(request);
  return { ok: fallback.ok, producedBy: fallback.producedBy };
}

/**
 * The second arm of an A/B sample (D3d), or `null` when this product did not
 * draw one — see `docs/architecture/video-provider.md` §7.
 *
 * Runs only after the primary has already succeeded. A failed product returns a
 * failure outcome from `produceVideo` regardless, so generating a second video
 * for it would double the cost of a comparison that has one arm.
 *
 * A failed alternate is logged and dropped, never propagated. The sample is an
 * experiment running alongside the pipeline; turning a shippable video into a
 * failed product because the experiment's arm did not render would make
 * enabling sampling a reliability regression.
 *
 * **That holds for a thrown alternate as well as a returned failure**, which it
 * did not before: `generate()` is called one line above `return { ok: true }`,
 * with the primary's file already on disk and `result` already built, so an
 * exception out of the experiment's arm discarded a shippable video and failed
 * the product. `assembleVideo` has no catch of its own — `statSync` on a file
 * `existsSync` just approved, and anything `runFfmpeg` does not classify, both
 * escape it — and a real generative provider (D3e) is where a thrown SDK error
 * is the *expected* shape rather than the unlikely one. The `VideoGenerator`
 * contract asks for a `VideoFailure`, so a throw is a contract violation; this
 * is the arm where tolerating one costs nothing, because the only thing lost is
 * the second half of a comparison.
 */
async function generateAlternate(
  selection: GeneratorSelection,
  request: VideoRequest,
  producedBy: string,
  rate: number,
): Promise<VideoResult['alternate'] | null> {
  const plan = planAlternate(selection, request.productId, rate, producedBy);
  if (!plan.run) {
    if (plan.reason === 'no-alternate-generator') {
      console.warn(
        `[video-producer] video.abSampleRate is ${rate} but primaryGenerator and fallbackGenerator ` +
          `are the same — there is no second arm to sample against`,
      );
    }
    return null;
  }

  const altRequest = alternateRequest(request);
  console.log(
    `[video-producer] A/B sample: also generating ${request.productId} with ${plan.generator.name}`,
  );

  let alt: GenerationResult;
  try {
    alt = await plan.generator.generate(altRequest);
  } catch (err) {
    console.warn(
      `[video-producer] A/B alternate threw for ${request.productId} ` +
        `(${err instanceof Error ? err.message : String(err)}) — keeping the primary video`,
    );
    return null;
  }

  if (!alt.ok) {
    console.warn(
      `[video-producer] A/B alternate failed for ${request.productId} (${alt.failure?.kind ?? 'error'}) — ` +
        `keeping the primary video`,
    );
    return null;
  }

  return {
    videoPath: altRequest.outputPath,
    thumbnailPath: altRequest.thumbnailPath,
    generationMethod: alt.producedBy as GenerationMethod,
  };
}

/**
 * What the video stage did, and why it failed when it did.
 *
 * Mirrors `ScriptWriteOutcome` and `AssetCollectionOutcome`: the reason travels
 * on the return value, and `error` is non-optional so a failure exit that names
 * no reason does not compile.
 */
export type VideoProductionOutcome =
  | { ok: true; result: VideoResult }
  | { ok: false; error: string };

export async function produceVideo(
  product: QueuedProduct,
  script: ProductScript,
  manifest: AssetManifest,
  selection: GeneratorSelection = resolveGeneratorSelection(),
  sampleRate: number = resolveSampleRate(),
): Promise<VideoProductionOutcome> {
  console.log(`[video-producer] Producing video for: ${product.productName.slice(0, 60)}`);

  // The input gate runs here, not in `produceAllVideos` (TD8). While it lived in
  // the batch wrapper, `scripts/run-retry.ts` — which calls this function
  // directly — skipped it on every retry, so the 'Input validation failed'
  // structural signature was unreachable from the retry path and such a product
  // burned its attempt budget before dead-lettering as max_attempts_exceeded.
  const inputError = validateInputs(manifest, script);
  if (inputError) {
    const errorMessage = `Input validation failed: ${inputError}`;
    console.error(`[video-producer] Input validation failed for ${product.tiktokShopId}: ${inputError}`);
    appendError({
      timestamp: new Date().toISOString(),
      agent: 'video-producer',
      message: errorMessage,
      productId: product.tiktokShopId,
    });
    return { ok: false, error: errorMessage };
  }

  const outDir = todayDir();
  const outputPath = resolve(outDir, `${product.tiktokShopId}-final.mp4`);
  const thumbnailPath = resolve(outDir, `${product.tiktokShopId}-thumb.jpg`);

  // Generate voiceover if script has VO text
  const voiceoverRequired = script.format === 'voiceover' || script.format === 'voiceover-before-after';
  let voiceoverPath: string | null = null;
  if (script.voiceover.length > 0) {
    voiceoverPath = resolve(getProjectRoot(), 'output', 'assets', product.tiktokShopId, 'vo.mp3');
    const ttsOk = await generateVoiceover(script.voiceover, voiceoverPath);
    if (!ttsOk) {
      if (voiceoverRequired) {
        console.error(`[video-producer] TTS failed for voiceover-required format "${script.format}" — cannot produce video`);
        const errorMessage = `TTS failed for voiceover-required format: ${script.format}`;
        appendError({
          timestamp: new Date().toISOString(),
          agent: 'video-producer',
          message: errorMessage,
          productId: product.tiktokShopId,
        });
        return { ok: false, error: errorMessage };
      }
      console.log('[video-producer] TTS failed — proceeding without voiceover (format allows it)');
      voiceoverPath = null;
    }
  }

  const request: VideoRequest = {
    productId: product.tiktokShopId,
    images: manifest.images,
    voiceoverPath,
    hookText: script.hook.text,
    hookDisplaySeconds: script.hook.displaySeconds,
    overlays: script.overlays,
    outputPath,
    thumbnailPath,
    totalDuration: script.durationTargetSeconds,
  };

  // Generate through the selected provider (D3c) rather than calling the
  // assembler directly.
  const generated = await generateWith(selection, request);

  if (!generated.ok) {
    const errorMessage = 'Video assembly failed';
    console.error(`[video-producer] Assembly failed for ${product.tiktokShopId}`);
    appendError({
      timestamp: new Date().toISOString(),
      agent: 'video-producer',
      message: errorMessage,
      productId: product.tiktokShopId,
    });
    return { ok: false, error: errorMessage };
  }

  const result: VideoResult = {
    productId: product.tiktokShopId,
    videoPath: outputPath,
    thumbnailPath,
    durationSeconds: script.durationTargetSeconds,
    format: script.format,
    // Whoever actually produced the file, which on a fallback is not the
    // generator that was asked first. The cast is safe because
    // `resolveGeneratorSelection` rejects any registry slug that is not a
    // GenerationMethod before generation begins.
    generationMethod: generated.producedBy as GenerationMethod,
    producedAt: new Date().toISOString(),
  };

  const alternate = await generateAlternate(selection, request, generated.producedBy, sampleRate);
  if (alternate) result.alternate = alternate;

  console.log(`[video-producer] Video ready: ${outputPath}`);
  return { ok: true, result };
}

export async function produceAllVideos(): Promise<number> {
  const selection = resolveGeneratorSelection();

  // Batch-level readiness, once per run. A primary that is merely unavailable
  // is not fatal while a fallback can stand in — that is the case this seam
  // exists for, and it is what lets a machine with no provider credential run
  // the whole pipeline on the slideshow.
  const primaryOk = await selection.primary.isAvailable();
  const fallbackOk = selection.fallback ? await selection.fallback.isAvailable() : false;

  if (!primaryOk && !fallbackOk) {
    const detail = selection.fallback
      ? `neither ${selection.primary.name} nor ${selection.fallback.name} is available`
      : `${selection.primary.name} is not available and no fallback is configured`;
    console.error(`[video-producer] ${detail} — cannot produce videos`);
    appendError({
      timestamp: new Date().toISOString(),
      agent: 'video-producer',
      message: `No video generator available: ${detail}`,
    });
    return 0;
  }

  if (!primaryOk) {
    console.log(
      `[video-producer] ${selection.primary.name} unavailable this run — ${selection.fallback!.name} will carry the batch`,
    );
  }

  const queue = readProductQueue();
  const pending = queue.filter((p) => p.status === 'script_ready');

  if (pending.length === 0) {
    console.log('[video-producer] No products with scripts ready');
    return 0;
  }

  console.log(`[video-producer] Processing ${pending.length} products`);
  let produced = 0;

  for (const product of pending) {
    const manifest = loadManifest(product.tiktokShopId);
    const script = loadScript(product.tiktokShopId);

    if (!manifest || !script) {
      const missing = !manifest ? 'manifest' : 'script';
      const errorMessage = `Missing ${missing} file on disk for script_ready product`;
      console.error(`[video-producer] Missing ${missing} for ${product.tiktokShopId} — marking as failed`);
      appendError({
        timestamp: new Date().toISOString(),
        agent: 'video-producer',
        message: errorMessage,
        productId: product.tiktokShopId,
      });

      const currentQueue = readProductQueue();
      const idx = currentQueue.findIndex((p) => p.id === product.id);
      if (idx !== -1) {
        const updated = currentQueue[idx]!;
        updated.status = 'video_failed';
        const failRecord: FailRecord = {
          status: 'video_failed',
          error: errorMessage,
          timestamp: new Date().toISOString(),
          attempt: (updated.failHistory?.filter((r) => r.status === 'video_failed').length ?? 0) + 1,
        };
        updated.failHistory = [...(updated.failHistory ?? []), failRecord];
        writeProductQueue(currentQueue);
      }
      continue;
    }

    // Input validation now happens inside `produceVideo`, so the retry path gets
    // the same gate (TD8). The reason comes back on the outcome rather than
    // being restated here.
    const outcome = await produceVideo(product, script, manifest, selection);

    const currentQueue = readProductQueue();
    const idx = currentQueue.findIndex((p) => p.id === product.id);
    if (idx !== -1) {
      const updated = currentQueue[idx]!;
      if (outcome.ok) {
        updated.status = 'video_ready';
      } else {
        updated.status = 'video_failed';
        const failRecord: FailRecord = {
          status: 'video_failed',
          error: outcome.error,
          timestamp: new Date().toISOString(),
          attempt: (updated.failHistory?.filter((r) => r.status === 'video_failed').length ?? 0) + 1,
        };
        updated.failHistory = [...(updated.failHistory ?? []), failRecord];
      }
      writeProductQueue(currentQueue);
    }

    if (outcome.ok) produced++;
  }

  console.log(`[video-producer] Produced ${produced} videos`);
  return produced;
}
