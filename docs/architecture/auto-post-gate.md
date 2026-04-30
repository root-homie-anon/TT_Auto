# Auto-Post Gate Design (D2)

**Status:** Approved design (Tony) — implementation routed to Doug + Ava per §10.
**Scope:** Per-run operator confirmation gate that authorises the future poster agent to post the current run's videos. Behind `config.features.autoPost`. Reversible up to the moment the poster fires.

---

## 1. Goal

Today the pipeline ends at "ready-to-post folder" and a human posts manually. D2 introduces a per-run **approval contract** (a state file) the poster reads before posting. The gate exists from day one even though the poster does not — D2a–D2c can ship while `autoPost: false`; D2d–D2e flip the switch.

The gate must be: **explicit per run** (stale approvals can't post today's videos), **granular** (per-video opt-in, never "approve all"), **reversible** (cancellable until the poster fires), **time-bounded** (`expiresAt` enforced), **idempotent** (already-posted IDs cannot be re-posted).

---

## 2. Contract: `state/approved-to-post.json`

Single canonical schema. Single file per run-in-flight. Atomic write (write-temp + rename). Lifecycle: **write (dashboard or CLI) → consume (poster) → archive (poster)**.

```json
{
  "runId": "2026-04-30-001",
  "approvedAt": "2026-04-30T15:00:00Z",
  "approvedVideos": [
    { "videoId": "abc123", "productSlug": "magnesium-glycinate", "title": "..." }
  ],
  "expiresAt": "2026-04-30T23:00:00Z",
  "source": "dashboard"
}
```

- `runId` — must match the current pipeline run's id (read from `last-run.json`). Mismatch → poster skips, file untouched until next run sweep.
- `approvedVideos` — only the items the operator explicitly checked. Empty array is legal and means "approved nothing"; poster archives without posting.
- `expiresAt` — defaults to **8 hours** after `approvedAt` (operator window). Past expiry → poster moves to `state/posted-archive/expired/` for diagnostics.
- `source` — `"dashboard" | "cli"`. Audit-only.

**Idempotency rule:** any `videoId` in `approvedVideos` that is also present in `posted.json` is silently skipped by the poster. The gate authorises *attempts*, not posts. This protects against a re-approval after a partial-failure run.

---

## 3. Where the gate lives in the pipeline

Today's pipeline ends at Step 5 (`buildPostingPackage`) with files in `output/<date>/ready/`. The poster is a new Step 7 invoked from `run-pipeline.ts`:

```
… → @content-manager (Step 5) → @analyst (Step 6) → @poster (Step 7, gated)
```

**Two-flag gate** (both must be true to post):
1. `config.features.autoPost === true` — master switch in `config.json`. Default: `false`.
2. A valid `state/approved-to-post.json` exists for the current `runId` and is unexpired.

**Decision: do NOT collapse these into one flag.** `autoPost` is a deployment-level kill switch; the gate file is per-run consent. Either alone is insufficient.

When `autoPost === false`: poster is fully bypassed — pipeline ends at Step 5 exactly as today. The dashboard's approval panel still renders (forward-compat) but with a banner explaining the flag is off; the gate file may still be written but has no effect.

When `autoPost === true` + no gate file (or expired/mismatched): poster logs `[poster] no valid approval for run <id> — skipping`, exits clean. **Not an error.** Same exit-clean behaviour as if the operator deliberately abstained.

When `autoPost === true` + valid gate: poster executes §6.

---

## 4. Lifecycle

| Step | Actor | Action |
|------|-------|--------|
| 1 | Operator | Opens dashboard or runs CLI, sees current run's `video-queue.json`. |
| 2 | Operator | Checks per-video opt-in boxes, clicks "Approve & Post". |
| 3 | Dashboard / CLI | Atomic write of `state/approved-to-post.json` (write-temp + rename). |
| 4 | Pipeline (next run, or invoked directly post-Step 6) | `run-pipeline.ts` invokes `postApprovedVideos()`. |
| 5 | Poster | Re-reads gate file, validates `runId` + `expiresAt` + `autoPost` flag. |
| 6 | Poster | For each `videoId`: skip if posted; else call platform API; append `posted.json` on success or `errors.json` on failure. |
| 7 | Poster | Move gate file to `state/posted-archive/<runId>.json` (success) or `state/posted-archive/expired/<runId>.json` (expiry). Never re-fires. |

Cancellation: operator clicks "Cancel pending approval" or runs `npm run approve -- --cancel` → file is unlinked. No archive — cancellation leaves no trace except the timestamped errors-log info line.

---

## 5. Dashboard surface — `<ApprovalPanel />`

Path: `dashboard/src/components/approval-panel.tsx`. Mounted on the main page. Reads `video-queue.json` + `approved-to-post.json` + `last-run.json` via `state-reader.ts` (extend with `readApproval()` + types).

Visual states (mirror `signals-panel.tsx` chip pattern):
- **No approval** — gray chip, list of queued videos with unchecked boxes, "Approve & Post" disabled until ≥1 box checked.
- **Approved (N videos, expires in Xh)** — emerald chip, list shows approved items, "Cancel pending approval" button visible.
- **Posted M/N** — emerald chip with progress, list shows posted vs failed (read from `posted.json`), no actions.
- **Expired** — amber chip + banner "Approval expired — re-approve to post".
- **autoPost = false** — neutral banner above the panel: "Auto-post disabled in config — approval flow is forward-compat only. Posts will not fire until `features.autoPost` is set to `true`."

A11y/visual: per-video checkboxes with explicit `<label>` association, dark-mode-first, `motion-reduce:animate-none` on any pulse, role=alert on banners. Path-locked to localhost — no auth (single-operator pilot, same posture as dead-letter route).

---

## 6. Poster agent contract (consumer side)

New module: `src/poster/index.ts`. New agent spec: `poster.md` (mirror existing agent .md format).

```ts
export interface PostFailure {
  videoId: string;
  productSlug: string;
  error: string;
}

export interface PosterResult {
  runId: string;
  postedCount: number;
  skippedCount: number;          // already-posted or videoId not in queue
  failures: PostFailure[];
  processedAt: string;           // ISO
}

export async function postApprovedVideos(): Promise<PosterResult>;
```

Behaviour:
1. Re-read `state/approved-to-post.json`. If absent → return zero-result, no error.
2. Validate: `runId === lastRun.runId` AND `now < expiresAt` AND `config.features.autoPost === true`. Any check fails → log, archive (or leave for next run on `runId` mismatch), return zero-result.
3. For each entry in `approvedVideos`:
   - If `videoId ∈ posted.json` → increment `skippedCount`, continue.
   - If `videoId ∉ video-queue.json` → log warning, increment `skippedCount`, continue.
   - Call platform API client (existing — same client the human handoff uses today).
   - On success: append to `posted.json` (use existing `markAsPosted()` helper from `src/content-manager/index.ts`), increment `postedCount`.
   - On failure: append to `errors.json` with `agent: 'poster'`, push to `failures[]`. **Sibling videos continue.**
4. Move gate file to `state/posted-archive/<runId>.json` — even when partial failures occurred. Re-firing requires a fresh approval (operator decides whether to re-queue failed items).

Errors are non-fatal at the agent level (mirrors `@asset-collector` pattern). The pipeline's `try/catch` in `run-pipeline.ts` wraps the call so a poster crash doesn't blow up the run summary.

---

## 7. Integration in `run-pipeline.ts`

After Step 6 (analyst), before final summary write:

```ts
if (config.features.autoPost) {
  console.log('\n--- Step 7: Poster ---');
  writeHeartbeat('poster');               // extend PipelineStage union
  const result = await postApprovedVideos();
  console.log(`[poster] posted=${result.postedCount} skipped=${result.skippedCount} failed=${result.failures.length}`);
}
```

`PipelineStage` in `src/shared/types.ts` and `dashboard/src/lib/state-reader.ts` gains `'poster'`. `STAGE_CONFIG` in `run-health.tsx` gains a poster row (suggest emerald-600 to differentiate from package/analyst). Heartbeat semantics unchanged.

---

## 8. Failure modes

| Mode | Detection | Behaviour |
|------|-----------|-----------|
| Gate file malformed JSON | `JSON.parse` throws | Log warning, treat as no approval, exit clean. File left in place for operator to inspect. |
| `runId` mismatch (stale) | Compare to `lastRun.runId` | Log info, leave file in place (next run may match), exit clean. |
| `videoId` not in current `video-queue.json` | Lookup miss | Log warning, skip that video, continue siblings. |
| Platform API failure on one video | Try/catch per call | Captured in `failures[]`, siblings continue, gate still archived. |
| Past `expiresAt` | `now >= expiresAt` | Log info, move to `state/posted-archive/expired/<runId>.json`, exit clean. |
| Concurrent write race (rare — single-operator) | Atomic write-temp + rename in writer; reader treats parse error as no-approval | Last writer wins. Acceptable for single-operator pilot. |
| `posted.json` already contains `videoId` | Lookup before API call | Increment `skippedCount`, continue. **Idempotent — gate authorises attempt, not duplicate.** |

---

## 9. Open questions (deferred — not decided here)

- **Q1.** Webhook approval (operator approves via email link) — out of scope for D2.
- **Q2.** Per-platform approval once D3 abstraction lands (TikTok yes, Instagram no) — defer until multi-platform is real.
- **Q3.** Long-lived `state/approval-audit.jsonl` for compliance trail. **Tony recommends yes once revenue starts** (one append-only line per approval+post event). Out of scope for D2 implementation.

---

## 10. Implementation roadmap

Each task is independently shippable. None depend on user credentials beyond the existing platform-API setup.

| Task | Owner | Deliverable |
|------|-------|-------------|
| **D2a** | Doug | `src/state/approval.ts` — schema (Zod), `readApproval()`, `writeApproval()` (atomic), `archiveApproval()` (success/expired variants), `cancelApproval()`. Vitest coverage: schema, expiry math, atomic-write semantics, archive paths, idempotent unlink. |
| **D2b** | Doug | `src/poster/index.ts` exporting `postApprovedVideos(): Promise<PosterResult>`. Mock platform-API client in tests. Cover all §8 failure modes. New `poster.md` agent spec. |
| **D2c** | Ava | `dashboard/src/components/approval-panel.tsx` per §5. Reuse `signals-panel.tsx` chip + banner patterns. Wire into `dashboard/src/app/page.tsx`. New POST/DELETE API route at `dashboard/src/app/api/approval/route.ts` (Zod-validated, mirrors dead-letter). Forward-compat banner when `autoPost: false`. |
| **D2d** | Doug | `scripts/approve.ts` + `npm run approve` — flags: `--run-id <id> --videos <csv>`, `--status`, `--cancel`. Headless fallback for cron / scripted ops. |
| **D2e** | Doug | Wire `postApprovedVideos()` into `scripts/run-pipeline.ts` per §7 behind `features.autoPost`. Extend `PipelineStage` union with `'poster'` in `src/shared/types.ts` and `dashboard/src/lib/state-reader.ts`. Add `STAGE_CONFIG` row in `run-health.tsx`. |

**Order:** D2a → D2b ‖ D2c ‖ D2d (parallelisable after D2a) → D2e. Elliot reviews D2c's API route before merge (per SEC2 precedent).

---

## 11. What this design is NOT

- **Not a frequency throttle.** The 5-videos-per-week pilot cap stays in `@content-manager` upstream of approval (TD4). The gate cannot exceed what content-manager already packaged.
- **Not a moderator.** Operator decides what to approve; we do not auto-filter video content.
- **Not multi-operator.** Single-operator localhost. A second-operator workflow re-opens auth scope (AffiliateForge precedent — out of scope here).
- **Not a kill switch for `@content-manager`.** Packaging continues unchanged regardless of approval state — approval gates the *post*, not the *package*.

---

## 12. Rollback

- Set `config.features.autoPost: false` → poster bypassed entirely. Manual workflow resumes immediately, no data migration.
- Unlink `state/approved-to-post.json` → halts in-flight approval before poster fires.
- All state is JSON files; no DB schema to undo. Reverting D2a–D2e is straightforward `git revert` per task.
