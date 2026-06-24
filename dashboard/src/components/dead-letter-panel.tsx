'use client';

import { useCallback, useEffect, useState } from 'react';
import type { DeadLetterEntry, FailRecord } from '@/lib/dead-letter';

// ─── Data fetching ────────────────────────────────────────────────────────────

interface ActionErrorBody {
  error?: string;
}

async function fetchDeadLetter(): Promise<DeadLetterEntry[]> {
  const res = await fetch('/api/dead-letter', { cache: 'no-store' });
  if (!res.ok) throw new Error(`Failed to load dead-letter queue (${res.status})`);
  const data = (await res.json()) as { deadLetter: DeadLetterEntry[] };
  return data.deadLetter;
}

// ─── Fail-history row ─────────────────────────────────────────────────────────

function FailHistory({ failures }: { failures: FailRecord[] }) {
  if (failures.length === 0) return null;
  return (
    <ol className="mt-2 space-y-1">
      {failures.map((f, i) => (
        <li
          key={`${f.timestamp}-${i}`}
          className="text-xs text-gray-500 flex flex-wrap items-baseline gap-x-2"
        >
          <span className="text-gray-600">
            attempt {f.attempt} · {f.status}
          </span>
          <span className="text-gray-700" aria-hidden="true">
            ·
          </span>
          <time dateTime={f.timestamp} className="text-gray-600">
            {new Date(f.timestamp).toLocaleString()}
          </time>
          <span className="basis-full text-rose-400/80">{f.error}</span>
        </li>
      ))}
    </ol>
  );
}

// ─── Single dead-letter entry ─────────────────────────────────────────────────

function EntryRow({
  entry,
  busy,
  onRetry,
  onDrop,
}: {
  entry: DeadLetterEntry;
  busy: boolean;
  onRetry: () => void;
  onDrop: () => void;
}) {
  return (
    <li className="p-4 flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2">
          <p className="font-medium text-gray-200 truncate">{entry.name}</p>
          <span className="px-2 py-0.5 text-xs rounded bg-gray-800 text-gray-400 border border-gray-700/60 shrink-0">
            {entry.category}
          </span>
        </div>
        <p className="text-sm text-rose-300 mt-1">{entry.latestErrorReason}</p>
        <FailHistory failures={entry.recentFailures} />
      </div>

      <div className="flex gap-2 shrink-0 sm:pl-4">
        <button
          type="button"
          onClick={onRetry}
          disabled={busy}
          className="px-3 py-2 min-h-11 text-xs font-medium rounded-lg border border-emerald-500/30 text-emerald-300 transition-colors duration-150 hover:bg-emerald-500/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/50 disabled:opacity-40 disabled:cursor-not-allowed"
        >
          Retry
        </button>
        <button
          type="button"
          onClick={onDrop}
          disabled={busy}
          className="px-3 py-2 min-h-11 text-xs font-medium rounded-lg border border-rose-500/30 text-rose-300 transition-colors duration-150 hover:bg-rose-500/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-500/50 disabled:opacity-40 disabled:cursor-not-allowed"
        >
          Drop
        </button>
      </div>
    </li>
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

// ─── Action-error copy ────────────────────────────────────────────────────────

function actionErrorMessage(reason: string | undefined, statusCode: number): string {
  switch (reason) {
    case 'not_found':
      return 'Product is no longer in the queue — refreshing…';
    case 'not_failed_status':
      return 'Product is no longer in a failed state — refreshing…';
    default:
      return reason ?? `Action failed (${statusCode})`;
  }
}

// ─── Main component ───────────────────────────────────────────────────────────

export function DeadLetterPanel() {
  const [entries, setEntries] = useState<DeadLetterEntry[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [pendingId, setPendingId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoadError(null);
    try {
      setEntries(await fetchDeadLetter());
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Failed to load dead-letter queue');
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const act = useCallback(
    async (productId: string, action: 'retry' | 'drop') => {
      setPendingId(productId);
      setActionError(null);
      try {
        const res = await fetch('/api/dead-letter', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ productId, action }),
        });
        if (!res.ok) {
          const data = (await res.json().catch(() => ({}))) as ActionErrorBody;
          throw new Error(actionErrorMessage(data.error, res.status));
        }
      } catch (err) {
        setActionError(err instanceof Error ? err.message : 'Action failed');
      } finally {
        setPendingId(null);
        await load();
      }
    },
    [load],
  );

  return (
    <Shell>
      <div className="p-4 border-b border-gray-800 flex items-center justify-between">
        <h2 className="text-lg font-semibold text-gray-200">Dead-Letter Queue</h2>
        {entries !== null && entries.length > 0 && (
          <span
            role="status"
            className="px-2.5 py-1 text-xs rounded-full bg-rose-500/15 text-rose-400 border border-rose-500/20"
          >
            {entries.length} stuck
          </span>
        )}
      </div>

      <div className="p-4">
        {actionError && (
          <p role="alert" className="mb-3 text-sm text-rose-300">
            {actionError}
          </p>
        )}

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
        ) : entries === null ? (
          <p className="text-sm text-gray-500">Loading dead-letter queue…</p>
        ) : entries.length === 0 ? (
          <p className="text-sm text-gray-600">
            No products have exhausted their retries — the dead-letter queue is empty.
          </p>
        ) : (
          <ul className="-mx-4 -mb-4 divide-y divide-gray-800/60">
            {entries.map((entry) => (
              <EntryRow
                key={entry.productId}
                entry={entry}
                busy={pendingId === entry.productId}
                onRetry={() => void act(entry.productId, 'retry')}
                onDrop={() => void act(entry.productId, 'drop')}
              />
            ))}
          </ul>
        )}
      </div>
    </Shell>
  );
}
