'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import type { ApprovalState } from '@/lib/approval';
import { getGateStatus, formatRemaining, type GateStatus } from '@/lib/approval-view';

// ─── Status chip (presentational map — decision lives in lib/approval-view) ───

const STATUS_CHIP: Record<GateStatus, { label: string; classes: string }> = {
  'no-run': {
    label: 'No run',
    classes: 'bg-gray-500/15 text-gray-400 border border-gray-500/20',
  },
  idle: {
    label: 'Idle',
    classes: 'bg-gray-500/15 text-gray-400 border border-gray-500/20',
  },
  armed: {
    label: 'Armed',
    classes: 'bg-emerald-500/15 text-emerald-400 border border-emerald-500/20',
  },
  expired: {
    label: 'Expired',
    classes: 'bg-rose-500/15 text-rose-400 border border-rose-500/20',
  },
  'stale-run': {
    label: 'Stale run',
    classes: 'bg-amber-500/15 text-amber-400 border border-amber-500/20',
  },
};

function StatusChip({ status }: { status: GateStatus }) {
  const { label, classes } = STATUS_CHIP[status];
  return (
    <span role="status" className={`px-2.5 py-1 text-xs rounded-full ${classes}`}>
      {label}
    </span>
  );
}

// ─── Data fetching ────────────────────────────────────────────────────────────

interface ApproveErrorBody {
  error?: string;
  unknownIds?: string[];
}

async function fetchApprovalState(): Promise<ApprovalState> {
  const res = await fetch('/api/approval', { cache: 'no-store' });
  if (!res.ok) throw new Error(`Failed to load approval state (${res.status})`);
  return (await res.json()) as ApprovalState;
}

// ─── Pending-approval section ─────────────────────────────────────────────────

function PendingApproval({
  state,
  status,
  nowMs,
  onCancel,
  busy,
}: {
  state: ApprovalState;
  status: GateStatus;
  nowMs: number;
  onCancel: () => void;
  busy: boolean;
}) {
  if (state.approval === null) return null;
  const { approval } = state.approval;

  const warning =
    status === 'expired'
      ? 'This approval has lapsed its 8-hour window — the poster will ignore it. Cancel it and re-approve before the next run.'
      : status === 'stale-run'
        ? 'This approval is for an earlier pipeline run and will not fire. Cancel it and approve against the current run.'
        : null;

  return (
    <div>
      <h3 className="text-xs text-gray-500 uppercase tracking-wide mb-2">Pending Approval</h3>

      {warning && (
        <div
          role="alert"
          className="mb-3 px-3 py-2.5 rounded-lg border text-xs bg-rose-500/5 border-rose-500/20 text-rose-300"
        >
          {warning}
        </div>
      )}

      <div className="flex items-center gap-3 text-sm text-gray-300">
        <span>
          {approval.approvedVideos.length} video
          {approval.approvedVideos.length === 1 ? '' : 's'} approved
        </span>
        <span className="text-gray-700" aria-hidden="true">·</span>
        <span className="text-gray-500">via {approval.source}</span>
        <span className="text-gray-700" aria-hidden="true">·</span>
        <span className="text-gray-500">{formatRemaining(approval.expiresAt, nowMs)}</span>
      </div>

      <ul className="mt-2 flex flex-wrap gap-2">
        {approval.approvedVideos.map((v) => (
          <li
            key={v.videoId}
            className="px-2.5 py-1 text-xs rounded-full bg-gray-800 text-gray-400 border border-gray-700/60"
          >
            {v.title}
          </li>
        ))}
      </ul>

      <button
        type="button"
        onClick={onCancel}
        disabled={busy}
        className="mt-3 px-3 py-2 text-xs font-medium rounded-lg border border-rose-500/30 text-rose-300 transition-colors duration-150 hover:bg-rose-500/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-500/50 disabled:opacity-40 disabled:cursor-not-allowed"
      >
        Cancel approval
      </button>
    </div>
  );
}

// ─── Post-ready selection section ─────────────────────────────────────────────

function SelectionList({
  state,
  selected,
  onToggle,
  onApprove,
  busy,
}: {
  state: ApprovalState;
  selected: Set<string>;
  onToggle: (id: string) => void;
  onApprove: () => void;
  busy: boolean;
}) {
  return (
    <div>
      <h3 className="text-xs text-gray-500 uppercase tracking-wide mb-2">Awaiting Approval</h3>

      {state.postReady.length === 0 ? (
        <p className="text-sm text-gray-600">
          No videos are post-ready — approvals open after a run packages output.
        </p>
      ) : (
        <>
          <ul className="divide-y divide-gray-800/60">
            {state.postReady.map((v) => {
              const checked = selected.has(v.productId);
              return (
                <li key={v.productId}>
                  <label className="flex items-start gap-3 py-2.5 min-h-11 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => onToggle(v.productId)}
                      disabled={busy}
                      className="mt-0.5 h-4 w-4 shrink-0 rounded border-gray-600 bg-gray-800 accent-emerald-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/50 disabled:opacity-40"
                    />
                    <span className="flex-1 min-w-0">
                      <span className="block text-sm text-gray-300">{v.productName}</span>
                      <span className="block text-xs text-gray-500 mt-0.5">
                        Suggested {new Date(v.suggestedPostTime).toLocaleString()}
                      </span>
                    </span>
                  </label>
                </li>
              );
            })}
          </ul>

          <button
            type="button"
            onClick={onApprove}
            disabled={busy || selected.size === 0}
            className="mt-3 px-3 py-2 text-xs font-medium rounded-lg border border-emerald-500/30 text-emerald-300 transition-colors duration-150 hover:bg-emerald-500/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/50 disabled:opacity-40 disabled:cursor-not-allowed"
          >
            Approve {selected.size} selected
          </button>
        </>
      )}
    </div>
  );
}

// ─── Panel shell ──────────────────────────────────────────────────────────────

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <div className="rounded-xl border border-gray-800 bg-gray-900/50 overflow-hidden">
      {children}
    </div>
  );
}

// ─── Main component ───────────────────────────────────────────────────────────

export function ApprovalPanel() {
  const [state, setState] = useState<ApprovalState | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setLoadError(null);
    try {
      const next = await fetchApprovalState();
      setState(next);
      // Drop selections no longer in the post-ready queue.
      const ids = new Set(next.postReady.map((v) => v.productId));
      setSelected((prev) => new Set([...prev].filter((id) => ids.has(id))));
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Failed to load approval state');
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const post = useCallback(
    async (body: unknown) => {
      setBusy(true);
      setActionError(null);
      try {
        const res = await fetch('/api/approval', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        });
        if (!res.ok) {
          const data = (await res.json().catch(() => ({}))) as ApproveErrorBody;
          const reason =
            data.error === 'no_run'
              ? 'No pipeline run is recorded yet — run the pipeline first.'
              : data.error === 'unknown_ids'
                ? 'Some selected videos are no longer in the queue. Refreshing…'
                : (data.error ?? `Request failed (${res.status})`);
          throw new Error(reason);
        }
        setSelected(new Set());
        await load();
      } catch (err) {
        setActionError(err instanceof Error ? err.message : 'Action failed');
        await load();
      } finally {
        setBusy(false);
      }
    },
    [load],
  );

  const toggle = useCallback((id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const status: GateStatus | null = useMemo(
    () => (state ? getGateStatus(state) : null),
    [state],
  );
  const nowMs = Date.now();

  return (
    <Shell>
      <div className="p-4 border-b border-gray-800 flex items-center justify-between">
        <h2 className="text-lg font-semibold text-gray-200">Auto-Post Approval</h2>
        {status && <StatusChip status={status} />}
      </div>

      <div className="p-4 space-y-5">
        {loadError ? (
          <div className="space-y-3">
            <p role="alert" className="text-sm text-rose-300">
              {loadError}
            </p>
            <button
              type="button"
              onClick={() => void load()}
              className="px-3 py-2 text-xs font-medium rounded-lg border border-gray-700 text-gray-300 transition-colors duration-150 hover:bg-gray-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gray-500/50"
            >
              Retry
            </button>
          </div>
        ) : state === null || status === null ? (
          <p className="text-sm text-gray-500">Loading approval state…</p>
        ) : status === 'no-run' ? (
          <p className="text-sm text-gray-500">
            No pipeline run recorded — run the pipeline to surface videos for approval.
          </p>
        ) : (
          <>
            {actionError && (
              <p role="alert" className="text-sm text-rose-300">
                {actionError}
              </p>
            )}

            <PendingApproval
              state={state}
              status={status}
              nowMs={nowMs}
              onCancel={() => void post({ action: 'cancel' })}
              busy={busy}
            />

            <SelectionList
              state={state}
              selected={selected}
              onToggle={toggle}
              onApprove={() => void post({ action: 'approve', videoIds: [...selected] })}
              busy={busy}
            />

            <p className="pt-1 border-t border-gray-800/60 text-xs text-gray-600">
              Approvals stay inert until <code className="text-gray-500">features.autoPost</code> is
              enabled; posting otherwise remains manual.
            </p>
          </>
        )}
      </div>
    </Shell>
  );
}
