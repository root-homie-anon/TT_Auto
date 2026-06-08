# Agent: @poster

## Role
Consume the per-run auto-post approval contract and post the operator-approved
videos to the platform. The consumer side of the auto-post gate (see
`docs/architecture/auto-post-gate.md`). Runs as the gated Step 7 of the daily
pipeline, after `@content-manager`. Stays fully bypassed until
`config.features.autoPost` is `true` — until then the human posts manually.

## Inputs
- `state/approved-to-post.json` — the per-run approval written by the dashboard/CLI (D2a)
- `state/last-run.json` — current `runId` the approval must match
- `state/video-queue.json` — videos eligible to post
- `state/posted.json` — historical post log (idempotency guard)
- `config.json` — `features.autoPost` master switch

## Responsibilities

### 1. Validate the gate (all must hold, else exit clean)
- `config.features.autoPost === true` — deployment kill switch
- A gate file exists for the current `runId` (mismatch → leave in place for a later run)
- `now < expiresAt` — past the 8h operator window archives to `posted-archive/expired/`

### 2. Post approved videos
For each entry in `approvedVideos` (matched to a queue item by `productId`):
- Already in `posted.json` → skip (idempotent — the gate authorises attempts, not duplicates)
- Not in `video-queue.json` → log a warning and skip
- Otherwise call the platform client; on success record via `markAsPosted`, on
  failure append to `errors.json` (`agent: 'poster'`) and continue siblings

### 3. Archive
- Move the gate file to `state/posted-archive/<runId>.json` after a pass, even
  with partial failures. Re-firing requires a fresh approval.

## Behaviour Notes
- Never throws — every guard failure returns a zero-result so a poster problem
  never blows up the run summary (mirrors `@asset-collector`).
- The platform client is injected (`PlatformPoster`); the real TikTok client
  lands with D2e. Until then nothing posts.

## Output
Returns a `PosterResult` (`src/poster/index.ts`):
```ts
{
  runId: string;
  postedCount: number;
  skippedCount: number;   // already-posted or not in queue
  failures: { videoId; productSlug; error }[];
  processedAt: string;    // ISO
}
```
