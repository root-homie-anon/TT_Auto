import { existsSync, mkdirSync, readFileSync, writeFileSync, renameSync, unlinkSync } from 'fs';
import { resolve } from 'path';
import { z } from 'zod';
import { getProjectRoot } from './config.js';

/**
 * Auto-post gate state module (D2a). Owns the lifecycle of the per-run
 * operator-approval contract `state/approved-to-post.json` described in
 * `docs/architecture/auto-post-gate.md`: write (dashboard/CLI) → consume
 * (poster, D2b) → archive (poster). The gate ships while `features.autoPost`
 * is false — D2d/D2e flip the switch — so this module never posts anything;
 * it only reads, validates, writes, and archives the approval file.
 *
 * Lives in `src/shared/` alongside the existing `state.ts` state I/O module.
 * (The design doc names `src/state/approval.ts`, but `state/` is gitignored —
 * it is the runtime-state dir — so co-locating with the other state helpers in
 * `src/shared/` is the committable, convention-consistent home.)
 *
 * Reads are lenient by contract (design §8): a missing, malformed, or
 * schema-invalid gate file is treated as "no approval" and surfaced as `null`,
 * never an exception, so the poster exits clean rather than crashing the run.
 * Writes are atomic (write-temp + rename) so a concurrent reader never sees a
 * half-written file.
 */

/** Operator window: a written approval is valid for this many hours after approvedAt. */
export const APPROVAL_WINDOW_HOURS = 8;

/** Canonical gate-file name under `state/`. */
export const APPROVAL_FILE = 'approved-to-post.json';

/** Archive sub-tree under `state/` for consumed (posted) gate files. */
export const ARCHIVE_DIR = 'posted-archive';

/** Archive sub-tree under `state/` for expired gate files (kept for diagnostics). */
export const EXPIRED_ARCHIVE_DIR = 'posted-archive/expired';

const MS_PER_HOUR = 60 * 60 * 1000;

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
export type ArchiveVariant = 'success' | 'expired';

export interface WriteApprovalParams {
  runId: string;
  approvedVideos: ApprovedVideo[];
  source: ApprovalSource;
  /** Defaults to now. */
  approvedAt?: Date;
  /** Defaults to {@link APPROVAL_WINDOW_HOURS}. */
  windowHours?: number;
}

function stateDir(): string {
  const dir = resolve(getProjectRoot(), 'state');
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true });
  }
  return dir;
}

function approvalPath(): string {
  return resolve(stateDir(), APPROVAL_FILE);
}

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
 * Atomically write the gate file (write-temp + rename). Computes `approvedAt`
 * (now when omitted) and `expiresAt` (`approvedAt` + `windowHours`). Returns
 * the validated record. Throws when the constructed record is schema-invalid
 * (a caller bug — e.g. blank runId or videoId).
 */
export function writeApproval(params: WriteApprovalParams): Approval {
  const approvedAt = params.approvedAt ?? new Date();
  const approval: Approval = ApprovalSchema.parse({
    runId: params.runId,
    approvedAt: approvedAt.toISOString(),
    approvedVideos: params.approvedVideos,
    expiresAt: computeExpiry(approvedAt, params.windowHours ?? APPROVAL_WINDOW_HOURS),
    source: params.source,
  });
  const dest = approvalPath();
  const tmp = `${dest}.tmp`;
  writeFileSync(tmp, JSON.stringify(approval, null, 2), 'utf-8');
  renameSync(tmp, dest);
  return approval;
}

/**
 * Read the gate file. Returns `null` when the file is absent, is malformed
 * JSON, or fails schema validation — every such case is treated as "no
 * approval" so the consumer exits clean (design §8).
 */
export function readApproval(): Approval | null {
  const path = approvalPath();
  if (!existsSync(path)) {
    return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, 'utf-8'));
  } catch {
    console.warn('[approval] gate file is malformed JSON — treating as no approval');
    return null;
  }
  const result = ApprovalSchema.safeParse(parsed);
  if (!result.success) {
    console.warn('[approval] gate file failed schema validation — treating as no approval');
    return null;
  }
  return result.data;
}

/** True when a gate file is present on disk, regardless of its validity. */
export function approvalExists(): boolean {
  return existsSync(approvalPath());
}

/**
 * Move the gate file into the archive sub-tree, keyed by `runId`:
 * `success` → `state/posted-archive/<runId>.json`,
 * `expired` → `state/posted-archive/expired/<runId>.json`.
 * When the live gate file is already gone, the supplied `approval` is written
 * to the archive path instead, so archiving is reliable either way. Returns
 * the archive path.
 */
export function archiveApproval(approval: Approval, variant: ArchiveVariant): string {
  const subDir = variant === 'expired' ? EXPIRED_ARCHIVE_DIR : ARCHIVE_DIR;
  const dir = resolve(stateDir(), subDir);
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true });
  }
  const dest = resolve(dir, `${approval.runId}.json`);
  const live = approvalPath();
  if (existsSync(live)) {
    renameSync(live, dest);
  } else {
    writeFileSync(dest, JSON.stringify(approval, null, 2), 'utf-8');
  }
  return dest;
}

/**
 * Cancel a pending approval by unlinking the gate file — no archive, per
 * design §4. Returns `true` when a file was removed, `false` when none existed
 * (idempotent).
 */
export function cancelApproval(): boolean {
  const path = approvalPath();
  if (!existsSync(path)) {
    return false;
  }
  unlinkSync(path);
  return true;
}
