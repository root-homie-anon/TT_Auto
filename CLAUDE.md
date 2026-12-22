# TikTok Shop Content Engine

Produces ready-to-post TikTok videos for four affiliate creator channels (the owner's accounts, selling other sellers' products for commission), and tracks each account's videos, assets and performance. The owner posts by hand.

- **Design doc (source of truth):** `docs/design.md`. Section 3 is hard requirements. Section 10 lists open decisions: ask the owner before building a stage they affect.
- **v1 (Health is Wealth pipeline)** is archived at git tag `archive/v1-pipeline`. Don't port from it.
- Infrastructure is ported from `~/projects/Clipper_Craft` (queue, ffmpeg export/captions, LLM cost log, process runner). Check there before writing equivalents.

## Out of scope (by decision)

- Automated publishing, or any login to TikTok accounts. Don't port Clipper Craft's TikTok OAuth/draft upload.
- Account automation, or any engagement exchange between accounts.
- LIVE selling, filmed footage, physical samples.

## Commands

```bash
npm test             # vitest
npm run typecheck    # tsc
npm run runner       # job runner (claims queued jobs per lane)
npm run db:migrate   # prisma migrate dev (state/engine.db)
npm run db:generate  # regenerate src/generated/prisma after schema changes
```

## Layout

```
config.json        engine settings (paths, binaries, queue lanes, LLM model/prices, render)
channels/*.json    one file per channel: modes, formats, claim rules, listing requirements
prisma/            schema + migrations (SQLite at state/engine.db)
src/config/        zod schema + loader for config.json
src/channels/      zod schema + loader for channels/*.json
src/db/            openDb (WAL, busy timeout, foreign keys)
src/queue/         SQLite job queue: lanes cpu | net | llm, leases, retries, parking
src/proc/run.ts    the only place child processes are spawned (tree-kill on Windows and POSIX)
src/ffmpeg/        probe, captions (ASS word highlight + SRT), 2-pass loudness export
src/llm/cost.ts    every Claude call logged to LlmCall with cost
src/stages/        pipeline stages 1–8 (design doc section 5), one module each   [to build]
src/adapters/      vendor adapters: image, video, voice, try-on, listing intake  [to build]
src/compliance/    gate checks; fails closed                                     [to build]
data/  out/        listings/imports and hand-off packages (gitignored)
```

## Data model

`Account` (one per channel) → `AccountSnapshot` (imported follower/affiliate stats), `Video` → `VideoMetrics` (imported per-video stats, one row per import) and `Comment` (imported text, tallied by category). `Product` is a listing scored for a channel. `Asset` records every media file: `origin = listing` means real product pixels that must be used untouched.

## Rules for this codebase

- Product pixels come only from listing media and are never run through a generative model. Any compositing path must keep them byte-identical in their region.
- The compliance gate fails closed: an error inside a check is a reject, not a pass.
- Every video's package reminds the owner to set TikTok's AI-generated label.
- Keep core code cross-platform. It runs on macOS now and Windows later. Platform-specific code goes behind `process.platform` checks, as in `src/proc/run.ts`.
- Prisma on SQLite writes `@default` on `Json` columns as invalid SQL. Set JSON defaults in code instead.
- Secrets go through keymaster. Add each new vendor key to `SECRET_ENV_KEYS` in `src/proc/run.ts` so child processes never inherit it.
