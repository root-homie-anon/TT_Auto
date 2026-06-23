import { describe, it, expect } from 'vitest';
import { getGateStatus, approvalMatchesRun, formatRemaining } from '../approval-view';
import type { Approval, ApprovalState, ApprovalView } from '../approval';

// ─── Fixtures ─────────────────────────────────────────────────────────────────

function makeApproval(overrides: Partial<Approval> = {}): Approval {
  return {
    runId: 'run-1',
    approvedAt: '2026-06-23T10:00:00.000Z',
    approvedVideos: [{ videoId: 'p1', productSlug: 'p1', title: 'P1' }],
    expiresAt: '2026-06-23T18:00:00.000Z',
    source: 'dashboard',
    ...overrides,
  };
}

function makeView(overrides: Partial<ApprovalView> = {}): ApprovalView {
  return { approval: makeApproval(), expired: false, ...overrides };
}

function makeState(overrides: Partial<ApprovalState> = {}): ApprovalState {
  return { runId: 'run-1', postReady: [], approval: null, ...overrides };
}

// ─── getGateStatus ──────────────────────────────────────────────────────────

describe('getGateStatus', () => {
  it('returns no-run when no pipeline run is recorded', () => {
    expect(getGateStatus(makeState({ runId: null }))).toBe('no-run');
  });

  it('returns idle when a run exists but no approval is pending', () => {
    expect(getGateStatus(makeState({ approval: null }))).toBe('idle');
  });

  it('returns armed when a pending approval matches the current run and is in-window', () => {
    expect(getGateStatus(makeState({ approval: makeView() }))).toBe('armed');
  });

  it('returns expired when the pending approval has lapsed its window', () => {
    expect(getGateStatus(makeState({ approval: makeView({ expired: true }) }))).toBe('expired');
  });

  it('returns stale-run when the pending approval is for a different run', () => {
    const approval = makeView({ approval: makeApproval({ runId: 'run-0' }) });
    expect(getGateStatus(makeState({ runId: 'run-1', approval }))).toBe('stale-run');
  });

  it('prefers expired over stale-run when an old-run approval has also lapsed', () => {
    const approval = makeView({ approval: makeApproval({ runId: 'run-0' }), expired: true });
    expect(getGateStatus(makeState({ runId: 'run-1', approval }))).toBe('expired');
  });
});

// ─── approvalMatchesRun ───────────────────────────────────────────────────────

describe('approvalMatchesRun', () => {
  it('is true when the approval runId equals the current run', () => {
    expect(approvalMatchesRun(makeApproval({ runId: 'run-9' }), 'run-9')).toBe(true);
  });

  it('is false when the approval is for a different run', () => {
    expect(approvalMatchesRun(makeApproval({ runId: 'run-9' }), 'run-8')).toBe(false);
  });

  it('is false when there is no current run', () => {
    expect(approvalMatchesRun(makeApproval({ runId: 'run-9' }), null)).toBe(false);
  });
});

// ─── formatRemaining ──────────────────────────────────────────────────────────

describe('formatRemaining', () => {
  const expiry = '2026-06-23T18:00:00.000Z';
  const expiryMs = new Date(expiry).getTime();

  it('renders hours and minutes when both remain', () => {
    expect(formatRemaining(expiry, expiryMs - (7 * 60 + 12) * 60_000)).toBe('7h 12m left');
  });

  it('renders minutes only when under an hour remains', () => {
    expect(formatRemaining(expiry, expiryMs - 12 * 60_000)).toBe('12m left');
  });

  it('renders hours only when minutes are zero', () => {
    expect(formatRemaining(expiry, expiryMs - 8 * 60 * 60_000)).toBe('8h left');
  });

  it('collapses a sub-minute remainder to under 1m', () => {
    expect(formatRemaining(expiry, expiryMs - 30_000)).toBe('under 1m left');
  });

  it('reads as expired at the exact boundary (now === expiresAt)', () => {
    expect(formatRemaining(expiry, expiryMs)).toBe('expired under 1m ago');
  });

  it('renders how long ago it expired once lapsed', () => {
    expect(formatRemaining(expiry, expiryMs + 5 * 60_000)).toBe('expired 5m ago');
  });

  it('renders hours and minutes ago for a long-lapsed approval', () => {
    expect(formatRemaining(expiry, expiryMs + (2 * 60 + 3) * 60_000)).toBe('expired 2h 3m ago');
  });
});
