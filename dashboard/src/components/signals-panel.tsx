import type { AnalystSignals } from '@/lib/state-reader';
import {
  getFreshnessState,
  formatLastAnalysisAge,
  getActiveInfluences,
  type FreshnessState,
  type ActiveInfluence,
} from '@/lib/signals';

// ─── Freshness chip ───────────────────────────────────────────────────────────

function FreshnessChip({ state }: { state: FreshnessState }) {
  if (state.status === 'empty') return null;

  let label: string;
  let colorClasses: string;

  if (state.status === 'fresh') {
    label = 'Fresh';
    colorClasses =
      'bg-emerald-500/15 text-emerald-400 border border-emerald-500/20';
  } else if (state.reason === 'age') {
    label = `Stale · ${state.daysAgo}d ago`;
    colorClasses = 'bg-rose-500/15 text-rose-400 border border-rose-500/20';
  } else {
    label =
      state.count === 0
        ? 'No contributing videos'
        : `Only ${state.count} video${state.count === 1 ? '' : 's'}`;
    colorClasses = 'bg-amber-500/15 text-amber-400 border border-amber-500/20';
  }

  return (
    <span
      role="status"
      className={`px-2.5 py-1 text-xs rounded-full border ${colorClasses}`}
    >
      {label}
    </span>
  );
}

// ─── Stale banner ─────────────────────────────────────────────────────────────

function StaleBanner({ state }: { state: FreshnessState }) {
  if (state.status !== 'stale') return null;

  const isAge = state.reason === 'age';
  const message = isAge
    ? `Signals are ${state.daysAgo} days old — exceeds the 14-day freshness window. Scoring is using neutral base weights.`
    : `Fewer than ${3} contributing videos (${state.count} recorded) — sample too small. Scoring is using neutral base weights.`;

  const colorClasses = isAge
    ? 'bg-rose-500/5 border-rose-500/20 text-rose-300'
    : 'bg-amber-500/5 border-amber-500/20 text-amber-300';

  return (
    <div
      role="alert"
      className={`mx-4 mt-3 px-3 py-2.5 rounded-lg border text-xs ${colorClasses}`}
    >
      {message}
    </div>
  );
}

// ─── Active influence row ─────────────────────────────────────────────────────

const RULE_LABELS: Record<ActiveInfluence['rule'], string> = {
  'commission-floor': 'Commission Floor',
  'avoid-categories': 'Avoid Categories',
  'high-perf-boost': 'High-Perf Boost',
};

const COLOR_DOT: Record<ActiveInfluence['color'], string> = {
  amber: 'bg-amber-400',
  rose: 'bg-rose-400',
  emerald: 'bg-emerald-400',
};

const COLOR_BADGE: Record<ActiveInfluence['color'], string> = {
  amber: 'bg-amber-500/10 text-amber-400',
  rose: 'bg-rose-500/10 text-rose-400',
  emerald: 'bg-emerald-500/10 text-emerald-400',
};

function InfluenceRow({ influence }: { influence: ActiveInfluence }) {
  const { rule, effect, detail, color } = influence;
  return (
    <div className="flex items-start gap-3 py-2.5 first:pt-0 last:pb-0">
      {/* Color dot — paired with text for a11y (color is not sole indicator) */}
      <span
        className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${COLOR_DOT[color]}`}
        aria-hidden="true"
      />

      <div className="flex-1 min-w-0">
        <span className="text-sm text-gray-300">{RULE_LABELS[rule]}</span>
        <p className="text-xs text-gray-500 mt-0.5 truncate" title={detail}>
          {detail}
        </p>
      </div>

      <span
        className={`shrink-0 px-2 py-0.5 text-xs rounded font-medium ${COLOR_BADGE[color]}`}
      >
        {effect}
      </span>
    </div>
  );
}

// ─── Category pill list ───────────────────────────────────────────────────────

function CategoryPills({
  categories,
  emptyText,
  color,
}: {
  categories: string[];
  emptyText: string;
  color: 'emerald' | 'rose';
}) {
  const pillClasses =
    color === 'emerald'
      ? 'bg-emerald-500/15 text-emerald-400 border border-emerald-500/20'
      : 'bg-rose-500/15 text-rose-400 border border-rose-500/20';

  if (categories.length === 0) {
    return <p className="text-sm text-gray-600">{emptyText}</p>;
  }

  return (
    <div className="flex flex-wrap gap-2">
      {categories.map((cat) => (
        <span
          key={cat}
          className={`px-2.5 py-1 text-xs rounded-full border ${pillClasses}`}
        >
          {cat}
        </span>
      ))}
    </div>
  );
}

// ─── Main component ───────────────────────────────────────────────────────────

interface SignalsPanelProps {
  signals: AnalystSignals | null;
}

export function SignalsPanel({ signals }: SignalsPanelProps) {
  // ── Empty state ─────────────────────────────────────────────────────────────
  if (signals == null) {
    return (
      <div className="rounded-xl border border-gray-800 bg-gray-900/50 p-6">
        <h2 className="text-lg font-semibold text-gray-200">Analyst Signals</h2>
        <p className="mt-2 text-sm text-gray-500">
          No analyst data yet — signals generate after videos are posted with
          performance data.
        </p>
      </div>
    );
  }

  const freshnessState = getFreshnessState(signals);
  const isEffective = freshnessState.status === 'fresh';

  // Only show active influences when signals are fresh — stale signals are
  // not influencing scoring so showing them as "active" would mislead.
  const activeInfluences = isEffective ? getActiveInfluences(signals) : [];

  const lastAnalysisAge = formatLastAnalysisAge(signals.updatedAt);
  const lastAnalysisDate = new Date(signals.updatedAt).toLocaleDateString(
    undefined,
    { month: 'short', day: 'numeric', year: 'numeric' },
  );
  const videoCount = signals.contributingVideoCount ?? 0;

  return (
    <div className="rounded-xl border border-gray-800 bg-gray-900/50 overflow-hidden">
      {/* ── Header ────────────────────────────────────────────────────────── */}
      <div className="p-4 border-b border-gray-800 flex items-center justify-between">
        <h2 className="text-lg font-semibold text-gray-200">Analyst Signals</h2>
        <FreshnessChip state={freshnessState} />
      </div>

      {/* ── Stale banner ──────────────────────────────────────────────────── */}
      <StaleBanner state={freshnessState} />

      <div className="p-4 space-y-5">
        {/* ── Last analysis ───────────────────────────────────────────────── */}
        <div>
          <h3 className="text-xs text-gray-500 uppercase tracking-wide mb-2">
            Last Analysis
          </h3>
          <div className="flex items-center gap-3 text-sm text-gray-300">
            <span>{lastAnalysisAge}</span>
            <span className="text-gray-700" aria-hidden="true">·</span>
            <span className="text-gray-500">{lastAnalysisDate}</span>
            <span className="text-gray-700" aria-hidden="true">·</span>
            <span
              aria-label={`Based on ${videoCount} video${videoCount === 1 ? '' : 's'}`}
              className="text-gray-500"
            >
              {videoCount} video{videoCount === 1 ? '' : 's'}
            </span>
          </div>
        </div>

        {/* ── Active scoring influences ────────────────────────────────────── */}
        <div>
          <h3 className="text-xs text-gray-500 uppercase tracking-wide mb-2">
            Active Scoring Influences
          </h3>

          {!isEffective ? (
            <p className="text-sm text-gray-600">
              None — signals are not currently influencing scoring.
            </p>
          ) : activeInfluences.length === 0 ? (
            <p className="text-sm text-gray-600">
              No active adjustments — all products scored on base weights.
            </p>
          ) : (
            <div className="divide-y divide-gray-800/60">
              {activeInfluences.map((inf) => (
                <InfluenceRow key={inf.rule} influence={inf} />
              ))}
            </div>
          )}
        </div>

        {/* ── Category lists ───────────────────────────────────────────────── */}
        <div className="pt-1 border-t border-gray-800/60 grid gap-4 sm:grid-cols-2">
          <div>
            <h3 className="text-xs text-gray-500 uppercase tracking-wide mb-2">
              High Performing
            </h3>
            <CategoryPills
              categories={signals.highPerformingCategories ?? []}
              emptyText="Insufficient data"
              color="emerald"
            />
          </div>

          <div>
            <h3 className="text-xs text-gray-500 uppercase tracking-wide mb-2">
              Avoid
            </h3>
            <CategoryPills
              categories={signals.avoidCategories ?? []}
              emptyText="None flagged"
              color="rose"
            />
          </div>
        </div>

        {/* ── Notes (if any) ───────────────────────────────────────────────── */}
        {signals.notes && (
          <div className="pt-1 border-t border-gray-800/50">
            <p className="text-xs text-gray-500 italic">{signals.notes}</p>
          </div>
        )}
      </div>
    </div>
  );
}
