# TT_Auto — Project State

## Identity
**Project:** Health is Wealth (TT_Auto)
**Purpose:** Automated TikTok Shop affiliate content pipeline for a single health/wellness channel. Research trending products → collect assets → write scripts → produce videos → package for manual posting. Human posts only; everything upstream is automated. Designed to scale to multiple niche channels once channel one proves the model.
**Root:** `/Users/macmini/projects/TT_Auto`

## Status
**Pipeline is built end-to-end and working.** All five phases of `docs/architecture/phased-build-plan.md` have shipped (see git log: `feat: phase 1`, `feat: implement phases 2-5`, and subsequent hardening commits). Error recovery (retry + dead-letter + file locking), pilot-aware captions, and a Vitest suite measured at **1531 tests across 64 files** on 2026-09-30 are also in (this line read "99-test" until then, which had been stale for months — measure it, do not carry it forward). Working tree is clean on `main`.

Current phase: **Operational hardening + daily-run discipline.** The phased plan solved correctness and reliability. What remains is automation, observability in the dashboard, and the missing pieces the plan explicitly excluded (auto-posting, TikTok analytics ingest, retry-from-previous-run).

**Last session (2026-10-19, autonomous cron):** **TD17's second half — the config contract pinned key presence but not key *type*, which is the other half of the failure class TD17 itself names.** `loadConfig` is a cast, so a `"60"` where `number` is declared was exactly as invisible as an undeclared key: it reaches arithmetic as a string and compiles clean. `typeDisagreements` now compares every leaf's JSON shape to its declared type, array elements included, and the mapping is **total** — an unrecognised declared type throws rather than being skipped. Measured: **42 config leaves, 56 declared fields, 0 disagreements**, so it is a clean gate rather than a baseline. Separately, the `UNDECLARED_BY_DESIGN` allowlist that lets the gate ship while TD17's resolution is a user call could have **absorbed** the next finding — asserting a list against itself catches nothing, since both sides move together — so each entry is now asserted to have no production reader (searching the dotted path, because a search for `schedule` alone matches the unrelated `posting-schedule.ts`). Four mutations land, including a real type lie written into `config.json` and the absorption case, which fails 3. Suite **80 files / 1883 tests** root (+14, no new file; the 1869 recorded below was accurate) and **10 files / 227** in `dashboard/`; `tsc --noEmit` exit 0 on both. **Recorded for the next firing:** no config field is union-typed, which is why the `kling` incident was possible — `video.primaryGenerator` is typed `string`, so a slug naming nothing is well-typed, and the only guard fires at selection time in production rather than in CI. A static assertion that the configured generator slugs resolve against the registry is the natural next item.

**Prior session (2026-10-15, autonomous cron):** **the A/B sample's arm could discard a shippable video (TD20).** `generateAlternate`'s docblock promises a failed alternate is "logged and dropped, never propagated", and the code honoured that for a returned failure only — the `generate()` call was unguarded, sits after `result` is built and one line above `return { ok: true, result }`, and `assembleVideo` has no catch of its own. A throw out of the experiment's arm therefore failed a product whose primary video was already on disk. Wrapped in a `try`/`catch` that logs and returns `null`, so the docblock is true for both shapes. 13 existing alternate tests could not see it because `fakeGenerator` cannot throw; a `throwingGenerator` and three cases now pin it, and the wrong fix (swallow the throw but record an alternate anyway) is rejected by one of them. Suite **80 files / 1869 tests, 0 failures** — the 74/1739 recorded under TD17 was stale. Also recorded: `run-pipeline.ts:137` indexes the stage-policy table unguarded where its two sibling call sites both check first, which is safe today only because its input descends from `getRetryableProducts`.

**Prior session (2026-10-12, autonomous cron):** **the coverage floor re-measured after TD14 and the live-logic floor adjudicated — no defect left in it (TD15).** Suite **1719 passed / 1719 across 377 suites, 0 failures**; the 1719 TD2 recorded on 2026-10-08 was accurate.

TD14's carried pointer named the wrong file: it listed `analyst/index.ts` at br 73.68% as the next floor, but after TD14 landed that file is not in the bottom fourteen at all, and the module now reading 73.68% is **`src/asset-collector/index.ts`** — a different file sharing the number by coincidence of small denominators. **Re-measure a floor pointer; never carry one forward.**

All 20 of `asset-collector/index.ts`'s uncovered branches were read and adjudicated **benign**: `existsSync`-before-`mkdirSync` guards made moot by `recursive: true`, six absent-field `?? []` defaults on optional ScrapeCreators fields, an `instanceof Error` arm, a `!specs.has()` check that is redundant on a `Set` (and correctly load-bearing at the analogous array site in `extractBenefits`), and two `continue` skips in the image loop whose shortfall is already handled at `:241` by an exit worded *"Image downloads fell short"* rather than *"Insufficient images"*, deliberately, so `retry-policy.ts` reads it transient. The one candidate that looked live — `url.includes('.png') ? 'png' : 'jpg'`, a loose substring test of this fleet's recurring kind — is **cosmetic, measured not assumed**: ffmpeg gets explicit `-i <path>` args and sniffs content, and a PNG copied to `mislabelled.jpg` decodes against the real binary with exit 0.

**So the coverage-floor vein in `src/` is worked out.** The next firing should hunt by defect shape (the method behind the 10-05, 10-07 and 10-08 findings) or take an open `[USER-VERIFY]` product decision — not re-rank by coverage.

**Earlier session (2026-10-08, autonomous cron):** `state/errors.json` retention reached only one of four entry points (TD2 — fixed on the write path in `appendError`, plus a naive-date filter that silently dropped undateable entries), and `run-retry.ts`'s shell covered (TD14).

**Prior session (2026-10-01, autonomous cron):** **all ten operator entry points guarded and each with a test file** — `check-queue.ts`, `run-video.ts` and `run-researcher.ts` closed the set, and making `run-video.ts` importable surfaced a real defect: it stranded the pipeline lock on every failure exit, because `releaseLock()` sat on the happy path only and the three failure exits called `process.exit(1)`, which does not unwind. (This line previously read "6 of the 10 … remaining unimportable: check-queue.ts, run-video.ts, run-researcher.ts" — it was one firing stale and is corrected 2026-10-12.)

`approve.ts` is the highest-stakes of the set: it writes `state/approval.json`, the gate the poster (D2b) reads to decide what posts to a live account, and it called `main()` at import time — so importing it to reach that write would perform it, and the `process.exit(1)` refusals would have killed the runner on the way. The *selection* was already covered (`src/poster/approve-cli.ts` is pure and tested); what nothing could reach was the half deciding whether a gate is written **at all**. 28 tests, with `approve-cli.ts` kept REAL so the dedup/unknown-id logic runs for real rather than being restated by a mock. The one worth naming: **a partial selection (`p1` valid, `nope` not) must write nothing** — a shell that wrote what it could would authorize a real post off a mistyped id.

`weekly-report.ts` is ten lines and is not a read: `analyzePerformance()` is the only writer of `analyst-signals.json`, which `researcher/scorer.ts` and `scriptwriter/prompt-builder.ts` both consume. So `npm run weekly-report` changes what the next run queues and what it writes scripts about, and the **order** matters — the report describes the state before the analysis that overwrites it. 3 tests; swapping the two statements leaves the other two green, which is why the order has its own test.

**Checked and cleared rather than assumed, so nobody re-derives it:** the CLI reads `readVideoQueue()` unfiltered while the dashboard's `readPostReadyQueue()` filters `status === 'post_ready'` — a surface disagreement on the face of it. It is latent, not live: `VideoQueueItem.status` is the literal type `'post_ready'`, and both post paths (`markAsPosted` directly, and `src/poster/index.ts` via it) **remove** the item from the queue, so a posted video is gone rather than left behind in a non-post-ready state. The dashboard filter is defensive. No change made. Also confirmed not a defect: `--list` prints `productId` under a "videoId  product" header, which is correct because `videoId` joins on `productId` by design.

**Receipts.** Suite **1544/65 → 1575/67 (+31)**, baseline measured by holding the two new files out and re-running, not carried forward — the 1531 figure in the Status line above was stale. `tsc --noEmit` exit 0 on both root and dashboard. The entry guard was probed **in both directions, in-tree**: `npx tsx scripts/approve.ts --help` prints usage (guard fires), and an in-tree module importing both files prints `IMPORTED_WITHOUT_RUNNING` (guard shut). Probing from `/tmp` would have reported a false negative. Three mutations, each killing only its own site: dropping the unknown-id `process.exit(1)` fails exactly 4 and leaves 24 green; stamping `source: 'dashboard'` fails exactly 1; swapping the weekly-report order fails exactly 1. Both sources restored by `cp` and `diff`-verified byte-identical.

**Prior session (2026-04-30):** **Phase C COMPLETE 5/5** — C3 freshness-guard log line (190 tests) + C4 dashboard signals panel Ava replacement of analyst-panel.tsx (216 tests). Phase D opened with D2 auto-post gate Tony design (199 lines). D2a-D2e implementation roadmap defined: D2a approval.ts (Doug) → D2b poster/index.ts (Doug) ‖ D2c approval-panel.tsx (Ava) ‖ D2d approve.ts CLI (Doug) → D2e wire run-pipeline (Doug). D1 USER-VERIFY-blocked on creator/business API cred; D3 needs Tony design.

## Architecture Snapshot

**Stack:** TypeScript (strict, ESM), Node via `tsx`, Vitest. Next.js dashboard in `dashboard/`. No database — all state is JSON files under `state/` (runtime, gitignored). FFmpeg for video assembly, `edge-tts` for voiceover, Anthropic SDK for scripts, ScrapeCreators API for product data.

**Pipeline (scripts/run-pipeline.ts):**
1. `@researcher` — ScrapeCreators search → score → queue (threshold 65)
2. `@asset-collector` — per-product image/video/spec fetch, writes `AssetManifest`
3. `@scriptwriter` — Anthropic-driven, format-selected per category
4. `@video-producer` — FFmpeg slideshow + edge-tts (Kling is config primary but ffmpeg-slideshow is current fallback-in-practice)
5. `@content-manager` — packages to `output/YYYY-MM-DD/`, enforces 5-per-week pilot cap
6. `@analyst` — `generateSignals()` + `analyzePerformance()` each run

**Status machine (src/shared/types.ts):** `queued → assets_ready → script_ready → video_ready → post_ready → posted`, with `*_failed` branches feeding into retry → `dead_letter`.

**State files (state/, gitignored at runtime):**
- `product-queue.json` · `video-queue.json` · `posted.json`
- `last-run.json` · `errors.json` · `research-log.json`
- `analyst-signals.json` · `pipeline.lock`

**Dashboard:** Next.js App Router, reads state/ directly via `lib/state-reader.ts`. Components exist for products, performance, research log, errors, last-run, pipeline stages, analyst panel.

## Constraints (Pilot Program — active until 5k followers)
- Max 5 promo videos per week (enforced by content-manager)
- Only promote products with Shop Performance Score ≥ 95
- No affiliate links in captions during pilot phase (pilot-aware captions shipped)
- Posting is manual; auto-post is behind a feature flag (`features.autoPost: false`)

## Known Gaps / Non-Goals (per phased-build-plan §"What This Plan Does NOT Include")
These were *explicitly* deferred and remain open:
- No auto-posting to TikTok — ready-to-upload folder is final output
- No TikTok Analytics API — performance entered manually via `update-performance.ts`
- No AI video generation API (Kling configured but slideshow is the working path)
- No additional data sources beyond ScrapeCreators
- No cron/scheduling — pipeline runs manually
- No retry-from-previous-run sweep — in-run retry + dead-letter only

## Key Files
- **Orchestrator doc:** `/Users/macmini/projects/TT_Auto/CLAUDE.md`
- **Canonical roadmap (historical):** `/Users/macmini/projects/TT_Auto/docs/architecture/phased-build-plan.md`
- **Config:** `/Users/macmini/projects/TT_Auto/config.json` · `.env.example`
- **Pipeline entry:** `/Users/macmini/projects/TT_Auto/scripts/run-pipeline.ts`
- **Types (source of truth):** `/Users/macmini/projects/TT_Auto/src/shared/types.ts`
- **Agent specs:** `/Users/macmini/projects/TT_Auto/{researcher,asset-collector,scriptwriter,video-producer,content-manager,analyst}.md`
- **Dashboard:** `/Users/macmini/projects/TT_Auto/dashboard/src/`

## Team (project-local agents under `.claude/agents/`)
`@researcher · @asset-collector · @scriptwriter · @video-producer · @content-manager · @analyst`
Marcus routes; Tony audits design changes before implementation; Doug implements backend; Ava owns dashboard.

## Default Stack Alignment
User preference is local Postgres + Auth.js + filesystem storage. TT_Auto currently uses **filesystem JSON state only** — no DB, no auth (it's a single-operator CLI). No Supabase anywhere. No migration needed.
---

## Git Strategy (active 2026-04-19)

**Linear on `main`. No feature branches. No `dev`. No PRs.**

- One task = one conventional commit (`feat:`, `fix:`, `chore:`, `docs:`, `refactor:`, `test:`) committed directly to `main`.
- Push only on explicit user confirmation in the current session.
- `~/.claude/hooks/pre-bash-git-guard.sh` still blocks `--no-verify`, force-push to main, secret-bearing paths, and staged secrets — those rules are non-negotiable.
- Full rules: `~/.claude/docs/rules/git.md`.

**Cleanup history:** all prior `feature/*` branches and any `dev` branch were intentionally deleted on 2026-04-19 after being fast-forwarded into `main`. Branch sprawl was costing more time than it was saving for a solo dev. **Do not recreate them.** If `git branch` shows only `main`, that is the correct state — not a sign of missing work.

**Branch exception (does not apply to this repo):** closely-coupled monorepos like Strong-Tower-Studio or lolight/yacad use `product/<slug>` branches because each branch maps to a distinct product variant.
