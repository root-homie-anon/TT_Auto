/**
 * Auto-post approval-gate helpers for the dashboard API route (D2c).
 *
 * Logic mirrors src/shared/approval.ts (gate lifecycle) and
 * src/poster/approve-cli.ts (queue→approval selection) — kept separate because
 * the dashboard is an isolated Next.js package that cannot import from the root
 * src/ tree (same constraint as dead-letter.ts).
 *
 * The gate file lives at `state/approved-to-post.json`. The dashboard runs from
 * `dashboard/`, so `cwd/../state` resolves to the repo-root `state/` dir — the
 * exact file the root poster (D2b) reads via getProjectRoot(), so a gate written
 * here is consumed there end-to-end. The gate only causes posting when
 * `features.autoPost` is on; this module only reads, validates, writes, cancels.
 *
 * Reads are lenient by contract (design §8): a missing, malformed, or
 * schema-invalid gate file is treated as "no approval" (`null`), never an
 * exception. Writes are atomic (write-temp + rename) so a concurrent poster
 * never sees a half-written file.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync, renameSync, unlinkSync } from 'fs';
import { resolve } from 'path';
import { z } from 'zod';

// ─── Gate constants (mirror src/shared/approval.ts) ───────────────────────────

/** Operator window: a written approval is valid for this many hours after approvedAt. */
export const APPROVAL_WINDOW_HOURS = 8;

/** Canonical gate-file name under `state/`. */
export const APPROVAL_FILE = 'approved-to-post.json';

const MS_PER_HOUR = 60 * 60 * 1000;

// ─── Schemas + types (mirror src/shared/approval.ts) ──────────────────────────

export const ApprovedVideoSchema = z.object({
  videoId: z.string().min(1),
  productSlug: z.string().min(1),
  title: z.string(),
});

export const ApprovalSchema = z.object({
  runId: z.string().min(1),
  approvedAt: z.iso.datetime(),
  approvedVideos: z.array(ApprovedVideoSchema),
  expiresAt: z.iso.datetime(),
  source: z.enum(['dashboard', 'cli']),
});

export type ApprovedVideo = z.infer<typeof ApprovedVideoSchema>;
export type Approval = z.infer<typeof ApprovalSchema>;
export type ApprovalSource = Approval['source'];

/** Post-ready queue item (mirror of VideoQueueItem in src/shared/types.ts). */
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

interface LastRunFile {
  runId?: string;
  [key: string]: unknown;
}

// ─── Filesystem helpers (mirror dead-letter.ts) ───────────────────────────────

const STATE_DIR = resolve(process.cwd(), '..', 'state');

function ensureStateDir(): void {
  if (!existsSync(STATE_DIR)) {
    mkdirSync(STATE_DIR, { recursive: true });
  }
}

function statePath(filename: string): string {
  ensureStateDir();
  return resolve(STATE_DIR, filename);
}

function readJson<T>(filename: string, fallback: T): T {
  const path = statePath(filename);
  if (!existsSync(path)) return fallback;
  try {
    return JSON.parse(readFileSync(path, 'utf-8')) as T;
  } catch {
    return fallback;
  }
}

// ─── Gate lifecycle ───────────────────────────────────────────────────────────

/** `expiresAt` = `approvedAt` + `windowHours`, as an ISO-8601 string. */
export function computeExpiry(
  approvedAt: Date,
  windowHours: number = APPROVAL_WINDOW_HOURS,
): string {
  return new Date(approvedAt.getTime() + windowHours * MS_PER_HOUR).toISOString();
}

/** True when `now` is at or past the approval's `expiresAt` (boundary counts as expired). */
export function isExpired(approval: Approval, now: Date): boolean {
  return now.getTime() >= new Date(approval.expiresAt).getTime();
}

/**
 * Read the gate file. Returns `null` when the file is absent, is malformed
 * JSON, or fails schema validation — every such case is treated as "no
 * approval" (design §8).
 */
export function readApprovalGate(): Approval | null {
  const path = statePath(APPROVAL_FILE);
  if (!existsSync(path)) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, 'utf-8'));
  } catch {
    return null;
  }
  const result = ApprovalSchema.safeParse(parsed);
  return result.success ? result.data : null;
}

export interface WriteApprovalParams {
  runId: string;
  approvedVideos: ApprovedVideo[];
  source: ApprovalSource;
  /** Defaults to now. */
  approvedAt?: Date;
  /** Defaults to {@link APPROVAL_WINDOW_HOURS}. */
  windowHours?: number;
}

/**
 * Atomically write the gate file (write-temp + rename). Computes `approvedAt`
 * (now when omitted) and `expiresAt`. Returns the validated record. Throws when
 * the constructed record is schema-invalid (a caller bug — e.g. blank runId).
 */
export function writeApprovalGate(params: WriteApprovalParams): Approval {
  const approvedAt = params.approvedAt ?? new Date();
  const approval: Approval = ApprovalSchema.parse({
    runId: params.runId,
    approvedAt: approvedAt.toISOString(),
    approvedVideos: params.approvedVideos,
    expiresAt: computeExpiry(approvedAt, params.windowHours ?? APPROVAL_WINDOW_HOURS),
    source: params.source,
  });
  const dest = statePath(APPROVAL_FILE);
  const tmp = `${dest}.tmp`;
  writeFileSync(tmp, JSON.stringify(approval, null, 2), 'utf-8');
  renameSync(tmp, dest);
  return approval;
}

/**
 * Cancel a pending approval by unlinking the gate file (no archive, design §4).
 * Returns `true` when a file was removed, `false` when none existed (idempotent).
 */
export function cancelApprovalGate(): boolean {
  const path = statePath(APPROVAL_FILE);
  if (!existsSync(path)) return false;
  unlinkSync(path);
  return true;
}

// ─── State readers ────────────────────────────────────────────────────────────

/** The current run's `post_ready` video queue. */
export function readPostReadyQueue(): VideoQueueItem[] {
  const queue = readJson<VideoQueueItem[]>('video-queue.json', []);
  return queue.filter((v) => v.status === 'post_ready');
}

/** The current pipeline run id, or `null` when no run has been recorded. */
export function readCurrentRunId(): string | null {
  return readJson<LastRunFile>('last-run.json', {}).runId ?? null;
}

// ─── Selection logic (mirror src/poster/approve-cli.ts) ───────────────────────

/**
 * kebab-case slug from a product name. Audit field only — the poster never
 * joins on it — so the mapping just needs to be stable and human-readable.
 */
export function slugify(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/** Map a queue item to its gate record (`videoId` = `productId`). */
export function toApprovedVideo(item: VideoQueueItem): ApprovedVideo {
  return {
    videoId: item.productId,
    productSlug: slugify(item.productName),
    title: item.productName,
  };
}

export interface ApprovalSelection {
  /** Resolved gate records, in request order, duplicates removed. */
  approvedVideos: ApprovedVideo[];
  /** Requested ids with no matching `post_ready` queue item. */
  unknownIds: string[];
  /** Requested ids supplied more than once (deduped in `approvedVideos`). */
  duplicateIds: string[];
}

/**
 * Resolve the operator's requested `videoId`s against the current `post_ready`
 * queue. Output follows request order; a repeated id is deduped and reported;
 * an id absent from the queue is reported so the caller can refuse a partial
 * approval. Never throws.
 */
export function resolveApprovalSelection(
  requestedIds: string[],
  queue: VideoQueueItem[],
): ApprovalSelection {
  const byId = new Map(queue.map((v) => [v.productId, v]));
  const approvedVideos: ApprovedVideo[] = [];
  const unknownIds: string[] = [];
  const duplicateIds: string[] = [];
  const seen = new Set<string>();

  for (const id of requestedIds) {
    if (seen.has(id)) {
      duplicateIds.push(id);
      continue;
    }
    seen.add(id);

    const item = byId.get(id);
    if (!item) {
      unknownIds.push(id);
      continue;
    }
    approvedVideos.push(toApprovedVideo(item));
  }

  return { approvedVideos, unknownIds, duplicateIds };
}

// ─── Operator actions consumed by the route ───────────────────────────────────

/** A pending approval plus whether it has lapsed against `now`. */
export interface ApprovalView {
  approval: Approval;
  expired: boolean;
}

/** GET payload: current run, candidate queue, and any pending approval. */
export interface ApprovalState {
  runId: string | null;
  postReady: VideoQueueItem[];
  approval: ApprovalView | null;
}

/** Read everything the approval panel needs in one shot. */
export function getApprovalState(now: Date = new Date()): ApprovalState {
  const approval = readApprovalGate();
  return {
    runId: readCurrentRunId(),
    postReady: readPostReadyQueue(),
    approval: approval ? { approval, expired: isExpired(approval, now) } : null,
  };
}

export type ApproveResult =
  | { ok: true; approval: Approval; duplicateIds: string[] }
  | { ok: false; reason: 'no_run' }
  | { ok: false; reason: 'unknown_ids'; unknownIds: string[] };

/**
 * Approve a granular set of `videoId`s for the current run. Refuses to write a
 * partial approval when any id is absent from the `post_ready` queue (mirrors
 * the CLI guard); duplicates are deduped and reported. Requires a recorded run.
 */
export function approveVideos(videoIds: string[]): ApproveResult {
  const runId = readCurrentRunId();
  if (!runId) return { ok: false, reason: 'no_run' };

  const { approvedVideos, unknownIds, duplicateIds } = resolveApprovalSelection(
    videoIds,
    readPostReadyQueue(),
  );

  if (unknownIds.length > 0) return { ok: false, reason: 'unknown_ids', unknownIds };

  const approval = writeApprovalGate({ runId, approvedVideos, source: 'dashboard' });
  return { ok: true, approval, duplicateIds };
}

/** Cancel any pending approval. `cancelled` is false when none existed. */
export function cancelPendingApproval(): { ok: true; cancelled: boolean } {
  return { ok: true, cancelled: cancelApprovalGate() };
}
