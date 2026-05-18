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
- [x] **D2. Auto-post gate (DESIGN done — see Done; D2a-D2e implementation roadmap to dispatch).** Tony's `docs/architecture/auto-post-gate.md` codifies schema + 5 D2-substep tasks. Doug picks up D2a (`src/state/approval.ts`) next.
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
- **D2 (DESIGN).** Auto-post gate design (Tony) — `docs/architecture/auto-post-gate.md` (199 lines). Schema: `{ runId, approvedAt, approvedVideos: [{videoId, productSlug, title}], expiresAt, source: "dashboard"|"cli" }`. Gate location: new Step 7 `@poster` after `@analyst`, gated by autoPost feature flag AND valid (matching runId, unexpired) gate file. Lifecycle: dashboard/CLI atomic-writes → poster validates → posts (skips already-posted IDs) → moves file to posted-archive. **D2a-D2e implementation roadmap (sequenced):** D2a (Doug) approval.ts module · D2b (Doug) poster/index.ts · D2c (Ava) approval-panel.tsx + /api/approval route · D2d (Doug) approve.ts CLI · D2e (Doug) wire into run-pipeline.ts behind autoPost flag. 8h gate-file expiry, atomic write-temp + rename, 2-flag gating (autoPost + gate-file), idempotent on already-posted videoIds. — `9f536e9` (2026-04-30)
