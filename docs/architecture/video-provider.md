# Video Provider Abstraction Design (D3)

Status: **design only — no code shipped.** Written by autonomous cron 2026-08-12
as the "Tony designs first" step D3 asks for. Section 2 answers OQ1 with
receipts; section 10 is the one decision that must come from the user before any
of this is built.

---

## 1. Goal

D3 asks for a `VideoGenerator` interface with slideshow as fallback and A/B
quality sampling, so the pipeline can produce video through a generative
provider (Kling / Runway) and fall back to the existing ffmpeg slideshow when
that provider is unavailable, too slow, or too expensive.

This document specifies the seam, the failure semantics, and the sampling
mechanism. It deliberately does **not** pick the primary provider — see §10.

---

## 2. OQ1, answered: Kling-as-primary is aspirational config

OQ1 asked: *"Is Kling actually intended as primary video generator, or is that
aspirational config?"* Answered empirically against the tree rather than from
the note, the same way TD3 was resolved.

`config.json` declares:

```json
"video": {
  "primaryGenerator": "kling",
  "fallbackGenerator": "ffmpeg-slideshow",
  "targetAspectRatio": "9:16",
  "targetResolution": "1080x1920",
  "fontPath": "..."
}
```

`ConfigShape.video` in `src/shared/config.ts:50-56` declares all five keys. But
grepping every consumer in `src/`, `scripts/`, and `dashboard/src/`:

| key | read by production code? |
|---|---|
| `primaryGenerator` | **no** — declaration only (`config.ts:51`) |
| `fallbackGenerator` | **no** — declaration only (`config.ts:52`) |
| `targetAspectRatio` | **no** — declaration only (`config.ts:53`) |
| `targetResolution` | **no** — declaration only (`config.ts:54`) |
| `fontPath` | yes — `ffmpeg-commands.ts:10`, validated at `config.ts:120` |

Four of the five keys are dead. Resolution is not read from config at all; it is
the module constant `RESOLUTION = '1080x1920'` at
`src/video-producer/ffmpeg-commands.ts:5`, and the aspect ratio is implied by
that constant plus the `scale=1920x3413` pre-scale on each input.

**So the answer to OQ1 is: aspirational.** There is no Kling integration, no
provider selection, and no fallback path — `produceVideo()`
(`src/video-producer/index.ts:46`) unconditionally calls `generateVoiceover()`
then `assembleVideo()`, which is the ffmpeg slideshow. The config presents an
architecture the code does not have, which is worse than an honest absence: an
operator reading `config.json` would reasonably conclude Kling is live and that
setting `primaryGenerator` changes behaviour. It does neither.

**Consequence for D3:** the work is not "swap the primary" — it is "build the
seam that makes these keys mean something", with the slideshow as the first and
initially only registered implementation.

---

## 3. The current path (what the seam has to preserve)

```
produceVideo(product, script, manifest)
  ├─ validateInputs(manifest, script)          → string | null
  ├─ generateVoiceover(script.voiceover, path)  → boolean      (tts.ts)
  └─ assembleVideo({ images, voiceoverPath, hookText, hookDisplaySeconds,
                     overlays, outputPath, thumbnailPath, totalDuration })
                                                → boolean      (assembler.ts)
```

`produceAllVideos()` (`index.ts:116`) preflights with `checkFfmpeg()` once, then
loops products. Two properties of this shape are load-bearing and must survive:

1. **Boolean success, not exceptions.** Both `generateVoiceover` and
   `assembleVideo` return `boolean` and log their own failure. The pipeline's
   error accounting depends on a failed product being skipped, not thrown.
2. **The preflight is provider-wide, not per-product.** `checkFfmpeg()` runs
   once for the batch. Any provider interface needs the same shape or the
   batch pays a readiness check per product.

---

## 4. The interface

```ts
// src/video-producer/provider.ts  (proposed)

export interface VideoRequest {
  productId: string;
  images: string[];
  voiceoverPath: string;
  hookText: string;
  hookDisplaySeconds: number;
  overlays: TextOverlay[];
  outputPath: string;
  thumbnailPath: string;
  totalDuration: number;
}

export interface VideoResult {
  ok: boolean;
  /** Which provider actually produced the file. Never the requested one on fallback. */
  producedBy: string;
  /** Set when ok=false. Classified, not free text — drives fallback vs abort. */
  failure?: VideoFailure;
}

export type VideoFailure =
  | { kind: 'unavailable' }   // provider not configured / no credential / down
  | { kind: 'rejected' }      // provider refused this input (content, duration, aspect)
  | { kind: 'timeout' }
  | { kind: 'error' };        // everything else

export interface VideoGenerator {
  readonly name: string;
  /** Batch-level readiness. Mirrors checkFfmpeg(). */
  isAvailable(): Promise<boolean>;
  generate(request: VideoRequest): Promise<VideoResult>;
}
```

`VideoRequest` is deliberately `AssemblyInput` plus `productId`. Inventing a new
richer request shape would force a translation layer on day one for a benefit
nobody has asked for; a generative provider that needs more (a prompt, a style
token) can read it off the script, which it already has access to by `productId`.

**`producedBy` is on the result, not inferred by the caller.** The whole point of
a fallback is that the requested provider is not always the one that ran, and
every downstream consumer — the manifest, the dashboard, the analyst's A/B
comparison — needs to know which one did. Inferring it from "did fallback
happen" is the kind of derived state that drifts.

---

## 5. Fallback semantics

Only `unavailable` and `timeout` fall back. `rejected` and `error` do not.

| failure | fall back to slideshow? | why |
|---|---|---|
| `unavailable` | yes | provider is down or unconfigured; the input is fine |
| `timeout` | yes | same input may well assemble fine locally |
| `rejected` | **no** | the provider refused *this input*; the slideshow would ship content the provider judged unusable |
| `error` | **no** | unknown state; may have partially written the output path |

A blanket "fall back on any failure" is the obvious design and the wrong one: it
converts a content rejection into a silent publish of the same content by another
route, which is precisely the check the rejection was.

Fallback is **single-hop**. The fallback provider's own failure is the product's
failure — no chains, no retry ladder. Retry is already owned by the retry sweep
(`docs/architecture/retry-policy.md`); a second, differently-shaped retry inside
the producer is how the two come to disagree about how many attempts a product
has had.

---

## 6. Selection

```ts
selectGenerator(config, registry): { primary: VideoGenerator; fallback: VideoGenerator | null }
```

Pure, testable, and the thing that finally makes §2's dead keys live. Rules:

- Unknown `primaryGenerator` slug → **hard fail at startup**, listing registered
  names. Silently falling back to the slideshow when the operator typed `klng`
  would mean the config lies in exactly the way it already does today.
- `fallbackGenerator === primaryGenerator` → fallback is `null`, logged once. Not
  an error; it is the honest way to say "no fallback".
- A registered-but-unavailable primary (credential missing) is **not** a config
  error — it is an `unavailable` at generate time, which is what fallback exists
  for. This is what lets a dev box with no Kling key run the full pipeline.

---

## 7. A/B quality sampling

Sampling belongs to the **caller**, not the interface. `produceAllVideos()`
decides, per product, whether this one is a sample; the generators stay unaware
they are being compared.

```ts
shouldSampleAlternate(productId: string, rate: number): boolean
```

Pure and deterministic — a stable hash of `productId` against `rate`, not
`Math.random()`. Determinism matters twice: a product retried by the sweep must
land in the same arm both times (or the comparison is polluted by re-rolls), and
the test suite can pin the split without stubbing randomness.

When sampled, **both** providers run and both outputs are kept
(`<outputPath>` and `<outputPath>.alt.mp4`), with `producedBy` recorded for each.
Only the primary's output enters the posting queue. Human comparison is the
first-pass judgement; the analyst can correlate later once posted samples
accumulate. Auto-selecting the "better" video is explicitly out of scope — there
is no quality metric in this repo that could justify it.

Sampling defaults to **off** (`rate: 0`). It doubles generation cost per sampled
product.

---

## 8. Config changes

```json
"video": {
  "primaryGenerator": "ffmpeg-slideshow",
  "fallbackGenerator": "ffmpeg-slideshow",
  "abSampleRate": 0,
  "targetAspectRatio": "9:16",
  "targetResolution": "1080x1920",
  "fontPath": "..."
}
```

Note the default flips `primaryGenerator` to `ffmpeg-slideshow` — the value that
matches what the code actually does. Shipping the seam while leaving `"kling"` in
place would preserve the §2 lie through the very change meant to fix it.

`targetResolution` / `targetAspectRatio` should become live in the same pass —
`RESOLUTION` at `ffmpeg-commands.ts:5` reads from config, keeping the current
value as the default. They are two of the four dead keys and the cheapest to
resurrect.

---

## 9. Implementation roadmap

One commit per step, in order:

- **D3a.** ✅ **SHIPPED 2026-08-12.** `provider.ts` — interface + `VideoFailure` +
  `selectGenerator` + `shouldSampleAlternate` (+ `shouldFallback`, the §5 table
  as code), pure, 24 tests, no consumers. Three deviations from the sketch
  above, all deliberate: the result type is **`GenerationResult`** (`VideoResult`
  is already the manifest record in `shared/types.ts`); `voiceoverPath` is
  `string | null`, matching the real `AssemblyInput` this request shape is
  defined as; and an unknown **fallback** slug hard-fails too, not just the
  primary, because a typo'd fallback silently reading as "no fallback" is the
  same failure §6 rejects.
- **D3b.** `SlideshowGenerator` — wraps the existing `assembleVideo` /
  `checkFfmpeg` behind the interface. Pure refactor; `produceVideo` still calls
  it directly. Suite must stay green with zero test changes.
- **D3c.** `produceAllVideos` selects through the registry; config keys go live,
  including `targetResolution` / `targetAspectRatio`.
- **D3d.** ✅ **SHIPPED 2026-08-13.** A/B sampling path + `.alt` output +
  `producedBy` in the manifest. `ab-sampling.ts` (pure: `planAlternate`,
  `withAltSuffix`, `alternateRequest`) + the `produceVideo` wiring, 44 tests.
  One deviation from §7's sketch: the alternate is named
  `<name>.alt.<ext>`, not `<outputPath>.alt.mp4` — the sketched form yields
  `.mp4.alt.mp4`, and a doubled extension reads as a half-written temp
  artifact and would let any future `*.mp4` sweep count one video twice.
  Two rules §7 did not state, both of which fall out of "the sample must not
  cost the pipeline anything": the alternate's **thumbnail** is redirected
  too (both generators write one, so a shared path would leave the shipping
  video beside the experiment's thumbnail), and a failed alternate is logged
  and dropped rather than failing the product. Sampling is also skipped when
  the fallback already carried the file — the alternate would be the
  generator that just produced it.
- **D3e.** The generative provider itself — **blocked on §10 and on a
  credential.** Everything above ships without it.

---

## 10. The decision this design does NOT make

**Which generative provider is primary — Kling, Runway, or neither — is the
user's call, and D3 should not proceed past D3d without it.**

What the design needs from that decision, beyond a name:

1. **Is generative video wanted at all,** or is the slideshow the product? Steps
   D3a–D3d are worth doing either way (they make four dead config keys honest and
   the resolution configurable), but D3e is wasted work if the answer is no.
2. **Cost ceiling per video.** This sets whether sampling is ever on and whether
   fallback-on-timeout is generous or tight.
3. **Which account.** Both providers are paid APIs; the credential decides
   whether `unavailable` is the normal state on this machine.

OQ2 (ScrapeCreators hit rate) is unrelated and does not gate this.

---

## 11. What this design is NOT

- Not a retry mechanism. Retry is the sweep's job (`retry-policy.md`).
- Not a quality judge. Sampling produces two files and stops.
- Not a queue change. The poster still sees exactly one video per product.
- Not a TTS abstraction. `generateVoiceover` stays where it is; a generative
  video provider that supplies its own audio is a D3e problem.
