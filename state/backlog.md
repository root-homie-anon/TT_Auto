# TT_Auto — Backlog

Ordered within each bucket. "Phase" refers to `state/roadmap.md`. Items not yet scheduled live under *Unscheduled*. Route through Marcus.

---

## Phase A — Daily-Run Discipline

(All Phase A tasks complete — see Done.)

## Phase B — Retry Sweep + Dead-Letter Review

- [ ] **B3. Dead-letter dashboard view.** New component + tab/section. Shows productName, category, fail history (last 3), last error. Retry/Drop buttons wired to the API route. *Owner: Ava.*
- [ ] **B4. Consecutive-retry guard.** In B1, additionally skip if `lastRetryAt` is in the current run's startTime window. *Owner: Doug — roll into B1.*

## Phase C — Performance Loop Closure

(All Phase C tasks complete 2026-04-30 — see Done.)

## Phase D — Deferred-Items Triage

Each D item is a separate mini-project. Marcus triggers when worthwhile.

- [ ] **D1. TikTok Analytics ingest (replace manual `update-performance.ts`).** Blocked on: creator/business API credential. If blocked, stays manual.
- [x] **D2. Auto-post gate (DESIGN done — see Done; D2a-D2e implementation roadmap to dispatch).** Tony's `docs/architecture/auto-post-gate.md` codifies schema + 5 D2-substep tasks. **Progress:** D2a `approval.ts` (`dfc254f`) ✓, D2b poster consumer `postApprovedVideos` (`aa04897`) ✓, D2d `approve.ts` CLI (`7fb2e28`) ✓, D2e poster wired into `run-pipeline.ts` Step 7 (2026-06-17) ✓. **Remaining:** D2c approval-panel.tsx + `/api/approval` route (Ava — dashboard, design-first) is the only open D2 substep. The gate is now wired end-to-end on the backend but stays inert until `features.autoPost` flips true AND a real `PlatformPoster` replaces the not-implemented seam (`createPlatformPoster`).
- [ ] **D3. Kling/Runway primary path.** Video provider abstraction — `VideoGenerator` interface, slideshow as fallback, A/B quality sampling. *Tony designs first.*

## Phase E — Channel-2

Deferred until revenue milestone. No backlog items yet.

---

## Unscheduled / Tech Debt

- [ ] **TD1. Output directory cleanup.** `output/YYYY-MM-DD/` grows forever. Add a sweep that deletes folders older than N days (config: `content.outputRetentionDays`, default 30). After Phase A. *Owner: Doug.*
- [ ] **TD2. `state/errors.json` size discipline.** `trimErrors()` keeps 7 days (per Phase 5 of original plan). Verify it's actually being called — spot-check in `run-pipeline.ts` line 58 confirms it is. Keep an eye on file size in practice. *No action unless size becomes a problem.*
- [ ] **TD3. Config hot-reload.** Currently config is read at startup. For long-running dashboard dev, a change requires restart. Low priority.
- [ ] **TD4. Content-manager weekly-limit clock.** Verify the 5-per-week rolling window behaves correctly across week boundaries. Write a targeted test if not already covered. *Owner: Doug or Chris.*
- [ ] **TD5. Vitest matrix expansion.** 99 tests exist; not all modules have coverage (e.g., content-manager, analyst lack dedicated test files). Add when touching those files, not as a standalone sweep.

## Security Review Queue

- [ ] **SEC1. `.env` + API key handling.** Any new code path reading env vars → Elliot review. Current state: no new routes, not yet needed.
- [ ] **SEC2. Dashboard mutation routes.** When B2 lands, Elliot reviews before merge.

## Research / Open Questions

- [ ] **OQ1.** Is `Kling` actually intended as primary video generator, or is that aspirational config? Confirm before D3 design work.
- [ ] **OQ2.** What's the real-world hit rate on ScrapeCreators search quality? Is there a signal in the research-log suggesting we need a second source despite the plan excluding one?
- [ ] **OQ3.** Does the pilot-cap logic (5/week) correctly count across a calendar week boundary (Sun→Mon) vs. a rolling 7-day window? CLAUDE.md says "per week" — confirm which semantics shipped. *Related: TD4.*

---

## Done

### Phase A — Daily-Run Discipline
- **A1.** Cron wrapper script — `scripts/cron-run.sh` + `pipeline.schedule: "02:00"` in config.json + `logs/` dir + `.gitignore` entry — `feature/cron-wrapper` (2026-04-18). Lock contention delegated to Node's acquireLock (signal-0 PID check); wrapper propagates pipeline exit code. 99 Vitest tests still green.
- **A2.** Stale-lock detection via PID liveness (acquireLock reclaims locks older than maxRunMinutes*2 with dead PIDs, logs reclaim to errors.json, level field added to PipelineError, 102 tests) — `933d2e6` (2026-04-20)
- **A3.** Per-stage heartbeat in last-run.json (LastRun extended with currentStage + stageStartedAt; writeHeartbeat closure wired into all 6 pipeline steps + finally; 106 tests) — `a616501` (2026-04-20)
- **A4.** Run-health dashboard panel — Ava designed + implemented (3-column even split, animate-ping live indicator with motion-reduce fallback, stage elapsed shown on live runs, border tracks status) — `b519850` (2026-04-21)

### Phase B — Failure Recovery
- **B0.** Tony's retry policy contract at docs/architecture/retry-policy.md (3 retryable states, per-stage cooldowns, structural failures bypass, dead-letter operator-only) — `1e9dc30` (2026-04-21)
- **B1.** Failure sweep at run start per B0 contract (retry-policy.ts const table + getRetryableProducts + sweep + FailRecord at all 7 *_failed sites + AppConfig.retry overrides + ffmpeg stage-halt sentinel; 135 tests) — `a627edf` (2026-04-21)
- **B2.** Dead-letter API route + business logic (dead-letter.ts + /api/dead-letter GET+POST + attempt-cap + structural-failure detection + zod-validated POST; 21 new tests, 156 total) — `9e8309e` (2026-04-21). Elliot review queued before any non-localhost exposure.

### Phase C — Performance Loop Closure
- **C0.** Signal-weights design doc — `docs/architecture/signal-weights.md`, three-rule bounded adjustment design unblocking C1-C4. Rule 1 commission floor (gate, return 0 below threshold). Rule 2 avoid-category penalty (cap at 50, not filter). Rule 3 high-perf-boost (flat +10, never multiplicative). Stale signals (>14d OR <3 videos) fall-through to baseScore. Hook patterns scoped to type but ignored by scorer (C2 owns). 4 user-attention gaps flagged: CLAUDE.md product-scoring (5 signals @ commission=25%) vs implemented (4 signals); static weights 35/30/20/15 ≠ CLAUDE.md table 30/25/20/15/10; commissionRate is null at scoring time (no-op until asset-collector populates); winningFormats unused. — `d361939` (2026-04-29)
- **C1.** applySignalAdjustments per Tony's C0 contract verbatim. Added `contributingVideoCount: number` to AnalystSignals. Three rules in spec order: commission floor (gate at threshold, return 0), avoid-category cap at 50, high-perf flat +10 (never compounded). `Math.max(0, Math.min(100, score))` final clamp. Stale-fallthrough emits one log line per run (not per product). analyst/index.ts populates `contributingVideoCount: withData.length`. 16 new tests in describe block, 174 total. — `dd492e7` (2026-04-29)
- **C2.** Hook pattern injection in scriptwriter prompt per Tony's C0 §4.4. New `buildHookPatternInjection()` in prompt-builder.ts: section after Hook Formulas, up to 3 bulleted exemplars. MAX_EXEMPLARS=3, MAX_EXEMPLAR_CHARS=200, payload ~670 chars. scriptwriter/index.ts reads signals once via existing readAnalystSignals(). Reuses isSignalsFresh() from scorer.ts directly (C1 export). Stale OR empty winningHookPatterns OR null → returns '', prompt byte-for-byte identical. 9 new tests, 183 total. — `8ff1c51` (2026-04-29)
- **C3.** Signal freshness guard log line. C1's `logSignalStatus()` already had correct stale-condition logic (null/>14d/<3 videos via isSignalsFresh, fires once per run, structured warn to state/errors.json) but was missing exact spec console line. C3 adds `console.log("[researcher] using neutral signal weights — stale or insufficient data")` byte-for-byte (em dash) at top of runResearcher() before product loop. logSignalStatus exported for testability. 7 new tests, 190 total. — `55dfa89` (2026-04-30)
- **C4.** Dashboard signals panel (Ava — design-first via ui-ux-pro-max). Decision: REPLACED `analyst-panel.tsx` (not extended) — existing had no freshness awareness, no influence mapping, no video count. New `signals-panel.tsx` 4-section operator panel: freshness chip (emerald/rose/amber by state), last-analysis row, active scoring influences, category pill lists. 3 states fully specified. Design doc `docs/design/signals-panel.md` + `design-system/tt-auto/MASTER.md`. `contributingVideoCount` added to dashboard's local AnalystSignals interface (was missing — in src/shared/types.ts since C1, never copied). 26 new tests, 216 total. **CLOSES PHASE C 5/5.** — `db17032` (2026-04-30)

### Phase D — Deferred-Items Triage
- **D2e.** Wire poster into `run-pipeline.ts` Step 7 behind the auto-post flag — `scripts/run-pipeline.ts` (Step 7 added) + `src/poster/platform-poster.ts` + `src/poster/__tests__/platform-poster.test.ts`, 5 new tests (2026-06-17, autonomous cron). Closes the backend half of D2: the gate designed in `docs/architecture/auto-post-gate.md` is now invoked end-to-end on every run. (a) New Step 7 after the analyst step calls `postApprovedVideos({ poster: createPlatformPoster() })` and folds any per-video `failures` into the run's `errors[]` summary (so a failed auto-post surfaces in the pipeline summary like any other stage error). **No autoPost re-check in run-pipeline** — `postApprovedVideos` already owns the full guard chain (master `features.autoPost` flag → per-run approval-gate presence → runId match → 8h expiry) and never throws, so duplicating the flag check here would split the single source of truth; the step is a guarded no-op today because `autoPost=false` short-circuits inside the consumer. (b) New `createPlatformPoster()` seam: the build plan explicitly defers a real TikTok Content Posting integration (and authoring a speculative one is out of scope), so the production `PlatformPoster` throws `PlatformPosterNotImplementedError(videoId)` on use. The gate is therefore **doubly inert** — bypassed entirely while the flag is false, and fail-safe-and-visible (a recorded `PostFailure` per video, never a crash, since the consumer's try/catch catches the synchronous throw) if someone flips the flag before a real client lands. Posting stays manual, preserving the pilot constraint. (c) 5 tests: `createPlatformPoster` returns a `post()` callable, throws `PlatformPosterNotImplementedError`, names the offending `videoId`, and points the operator at `features.autoPost`; the error is an `Error` subclass with a stable `name`. `npx tsc --noEmit` clean (exit 0); full `vitest run` green — **full suite 277 passing across 17 files** (+5). No backend lint script (tsc is the gate). Reviewed against `~/.claude/rules/code-quality.md` (no duplicated gate logic — the flag check stays solely in `postApprovedVideos`; no premature abstraction — the 3-line failure-fold is inline in the script per the "three lines beat a helper used once" rule; thin untested script shell, tested seam) and the auto-post-gate design (Step 7 placement after analyst, 2-flag gating preserved, idempotent consumer untouched). **Not run live:** `run-pipeline.ts` was not executed against a live run this firing (it drives the whole research→video pipeline); Step 7's wiring is a thin call into the D2b-tested consumer, and the new seam is unit-covered. **Remaining D2:** only D2c (Ava dashboard approval panel + `/api/approval`).
- **D2d.** Operator approve CLI — `scripts/approve.ts` (thin shell) + `src/poster/approve-cli.ts` (pure selection logic) + `src/poster/__tests__/approve-cli.test.ts`, 11 new tests (2026-06-17, autonomous cron). The command-line counterpart to the dashboard approval panel (D2c, still Ava's): writes the per-run `state/approved-to-post.json` gate consumed by the D2b poster, via D2a's `writeApproval({runId, approvedVideos, source: 'cli'})`. Granular by design (§1) — the operator passes each `videoId` explicitly; there is deliberately **no "approve all"** (the `--list` subcommand surfaces the run's `post_ready` ids so the operator can pick). Commands: `approve.ts <videoId>…` (approve specific videos), `--list` (show current run + post_ready queue), `--cancel` (unlink a pending gate via `cancelApproval`), `--help`/no-args (usage + queue listing). Guards: refuses to write when `last-run.json` has no `runId` (exit 1, "run the pipeline first"); refuses to write a **partial** approval when any requested id is absent from the `post_ready` queue (reports the unknown ids, exit 1, nothing written); warns-and-dedupes repeated ids. **Mapping decisions:** `videoId` ← `VideoQueueItem.productId` (the poster's join key — `VideoQueueItem` has no `title`/`productSlug`); the gate's audit-only `productSlug` ← `slugify(productName)` and `title` ← `productName`. All queue→approval mapping + id-validation lives in the pure, exported `resolveApprovalSelection(requestedIds, queue)` (+ `slugify`, `toApprovedVideo`) so it is testable without `fs`/`argv`/clock; `scripts/approve.ts` is a thin shell (untested, matching `update-performance.ts` convention). Tests: `slugify` (4 — space→hyphen, non-alnum-run collapse, leading/trailing trim, idempotent), `toApprovedVideo` (1 — productId→videoId + derived slug/title), `resolveApprovalSelection` (6 — all-in-request-order, unknown-id-excluded-and-reported, duplicate-deduped-and-reported, mixed-partition, empty-request, empty-queue-all-unknown). `npx tsc --noEmit` clean (exit 0); scoped + full `vitest run` green — **full suite 272 passing across 16 files** (+11). Reviewed against `~/.claude/rules/code-quality.md` (pure logic extracted from the script and tested; thin shell; no premature abstraction — the slug/title derivation is the one mapping a reviewer should sanity-check since `VideoQueueItem` carries neither) and the auto-post-gate design (granular opt-in, atomic write delegated to D2a, 8h window + autoPost flag both still required downstream). **Not run live:** `approve.ts` itself reads/writes runtime `state/` (gitignored) and was not executed against a live queue this firing; the gate write/read/archive path is covered by D2a's `approval.test.ts` and the selection logic by the new tests. **Backlog reconciliation:** D2a (`dfc254f`) and D2b (`aa04897`) shipped in prior firings but were not transcribed to Done — noted here. Pending: D2c (Ava dashboard panel + `/api/approval`) and D2e (wire poster into `run-pipeline.ts` behind `autoPost`).
- **D2 (DESIGN).** Auto-post gate design (Tony) — `docs/architecture/auto-post-gate.md` (199 lines). Schema: `{ runId, approvedAt, approvedVideos: [{videoId, productSlug, title}], expiresAt, source: "dashboard"|"cli" }`. Gate location: new Step 7 `@poster` after `@analyst`, gated by autoPost feature flag AND valid (matching runId, unexpired) gate file. Lifecycle: dashboard/CLI atomic-writes → poster validates → posts (skips already-posted IDs) → moves file to posted-archive. **D2a-D2e implementation roadmap (sequenced):** D2a (Doug) approval.ts module · D2b (Doug) poster/index.ts · D2c (Ava) approval-panel.tsx + /api/approval route · D2d (Doug) approve.ts CLI · D2e (Doug) wire into run-pipeline.ts behind autoPost flag. 8h gate-file expiry, atomic write-temp + rename, 2-flag gating (autoPost + gate-file), idempotent on already-posted videoIds. — `9f536e9` (2026-04-30)
