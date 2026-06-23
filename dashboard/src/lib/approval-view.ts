/**
 * Pure view-logic for the auto-post approval panel (D2c — panel half).
 *
 * The decisions that drive the panel's chip, banners, and expiry copy live here
 * so they are unit-testable without a DOM (the dashboard test env is `node`, and
 * the repo convention is: extract the decision to a tested `lib/`, keep the
 * component presentational — same split as `signals.ts` ⇄ `signals-panel.tsx`).
 *
 * Type-only imports from `./approval` are erased at compile time, so this module
 * never pulls that file's `fs`/`zod` runtime into the client bundle.
 */

import type { Approval, ApprovalState } from './approval';

/**
 * The gate's operator-facing status, in precedence order:
 * - `no-run`    — no pipeline run recorded; nothing can be approved yet
 * - `idle`      — a run exists but no approval is pending
 * - `expired`   — a pending approval has lapsed its 8h window (poster ignores it)
 * - `stale-run` — a pending approval is for a *different* run than the current
 *                 one (the poster validates runId, so it will never fire)
 * - `armed`     — a valid approval matches the current run and is in-window
 */
export type GateStatus = 'no-run' | 'idle' | 'expired' | 'stale-run' | 'armed';

/** Derive the gate status from a fetched {@link ApprovalState}. */
export function getGateStatus(state: ApprovalState): GateStatus {
  if (state.runId === null) return 'no-run';
  if (state.approval === null) return 'idle';
  if (state.approval.expired) return 'expired';
  if (state.approval.approval.runId !== state.runId) return 'stale-run';
  return 'armed';
}

/**
 * True when a pending approval belongs to the current run. A non-null run id
 * that differs means the approval is dead weight — the poster joins on runId.
 */
export function approvalMatchesRun(approval: Approval, currentRunId: string | null): boolean {
  return currentRunId !== null && approval.runId === currentRunId;
}

/**
 * Human-readable remaining-window copy for a pending approval, e.g.
 * `"7h 12m left"` while in-window or `"expired 5m ago"` once lapsed. The
 * boundary (now === expiresAt) reads as expired, matching `isExpired`'s `>=`.
 */
export function formatRemaining(expiresAt: string, nowMs: number): string {
  const diffMs = new Date(expiresAt).getTime() - nowMs;
  if (diffMs <= 0) return `expired ${formatDuration(-diffMs)} ago`;
  return `${formatDuration(diffMs)} left`;
}

/** Coarse `Hh Mm` duration; sub-minute spans collapse to `"under 1m"`. */
function formatDuration(ms: number): string {
  const totalMinutes = Math.floor(ms / 60_000);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours > 0 && minutes > 0) return `${hours}h ${minutes}m`;
  if (hours > 0) return `${hours}h`;
  if (minutes > 0) return `${minutes}m`;
  return 'under 1m';
}
