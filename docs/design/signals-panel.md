# Signals Panel — Design Spec (C4)

**Component:** `dashboard/src/components/signals-panel.tsx`
**Helper lib:** `dashboard/src/lib/signals.ts`
**Tests:** `dashboard/src/lib/__tests__/signals.test.ts`
**Status:** Design approved, implementing in C4.

---

## Decision: Replace analyst-panel.tsx

The existing `analyst-panel.tsx` shows only two category lists (high-performing, avoid) and a notes block. It has no freshness state, no contributing video count, no commission floor visibility, and no "active influence" mapping. C4 requires all four of these. Rather than patch a thin component into something it wasn't designed to be, C4 ships a new `signals-panel.tsx` with the full spec and updates `page.tsx` to use it. The old file is kept on disk (it doesn't break anything) but is no longer imported.

---

## Visual Hierarchy

```
┌─────────────────────────────────────────────────────────┐
│ Analyst Signals                    [Freshness chip]      │  ← h2 + role="status" chip
├─────────────────────────────────────────────────────────┤
│ [STALE BANNER — only when stale]                        │  ← amber/rose banner
├─────────────────────────────────────────────────────────┤
│ LAST ANALYSIS                                           │  ← h3
│  3 days ago · Apr 26, 2026  ·  Based on 12 videos      │
├─────────────────────────────────────────────────────────┤
│ ACTIVE SCORING INFLUENCES                               │  ← h3
│  ┌────────────────────────────────────────────────────┐ │
│  │ [rule row] Commission Floor   gate · 15%            │ │
│  │ [rule row] Avoid Categories   cap-50 · supplements  │ │
│  │ [rule row] High-Perf Boost    +10 · recovery        │ │
│  └────────────────────────────────────────────────────┘ │
├─────────────────────────────────────────────────────────┤
│ HIGH PERFORMING           │  AVOID                      │  ← h3 × 2
│  [recovery] [fitness]     │  [supplements]              │
└─────────────────────────────────────────────────────────┘
```

---

## States

### 1. Empty / null signals
```
Panel with gray border
h2: "Analyst Signals"
Body: "No analyst data yet — signals generate after videos are posted with performance data."
```
No freshness chip. No sections. Single-line message.

### 2. Stale signals (>14 days old OR contributingVideoCount < 3)

Two stale sub-cases with different chip colors:
- **>14 days:** chip = rose (`Stale · Xd ago`), banner = rose-tinted "Stale signals — using neutral base weights"
- **<3 videos:** chip = amber (`Insufficient data`), banner = amber-tinted "Fewer than 3 contributing videos — using neutral base weights"

Sections still render (the operator should see what the stale signals contain), but the banner makes clear these are not actively influencing scoring.

### 3. Fresh / loaded
Emerald freshness chip. No banner. All 4 sections render.

---

## Section Designs

### Freshness Chip (header right)

```tsx
<span role="status" className="px-2.5 py-1 text-xs rounded-full border {colorClasses}">
  {label}
</span>
```

| Condition | label | colorClasses |
|---|---|---|
| Fresh | `Fresh` | emerald |
| >14 days | `Stale · {N}d ago` | rose |
| <3 videos | `Insufficient data` | amber |

### Last Analysis Row

Single row under its h3:
```
{timeAgoLabel}  ·  {formattedDate}  ·  aria-label="Based on N videos" → "N videos"
```

`formatLastAnalysisAge(updatedAt)` → "3 days ago" / "stale 17 days ago"

### Active Scoring Influences

Three potential rows, one per rule. A row renders only if the rule is **active** (i.e., has a non-trivial value):
- Commission floor: renders if `minCommissionRateThreshold > 0`
- Avoid categories: renders if `avoidCategories.length > 0`
- High-perf boost: renders if `highPerformingCategories.length > 0`

If no rules are active, show: `"No active adjustments — all products scored on base weights."`

**Row anatomy:**
```
[colored rule-type dot]  [Rule name]       [effect badge]   [detail]
●  Commission Floor      gate              ≥ 15%
●  Avoid Categories      cap · 50          supplements, recovery (2)
●  High-Perf Boost       +10               fitness-tools, recovery (2)
```

Color coding per rule:
- Commission floor: amber (it's a gate — blocks products)
- Avoid categories: rose (negative signal)
- High-perf boost: emerald (positive signal)

Effect badge: small pill `bg-{color}-500/10 text-{color}-400` — same color family as the dot.

### Category Lists (bottom grid)

2-column grid (sm:grid-cols-2). Same pill design as existing analyst-panel. Kept for raw visibility even when influence rows are shown above — they're the source data, the influence rows are the derived interpretation.

Empty: "None flagged" / "Insufficient data" in text-gray-600.

---

## Pure Helper Functions (`dashboard/src/lib/signals.ts`)

```ts
// "3 days ago" | "stale 17 days ago" | "just now"
formatLastAnalysisAge(updatedAt: string): string

// ActiveInfluence[] — one entry per active rule
getActiveInfluences(signals: AnalystSignals): ActiveInfluence[]

// FreshnessState — drives chip + banner
getFreshnessState(signals: AnalystSignals | null): FreshnessState
```

```ts
type FreshnessState =
  | { status: 'empty' }
  | { status: 'fresh' }
  | { status: 'stale'; reason: 'age'; daysAgo: number }
  | { status: 'stale'; reason: 'insufficient'; count: number }

interface ActiveInfluence {
  rule: 'commission-floor' | 'avoid-categories' | 'high-perf-boost';
  effect: string;     // "gate", "cap · 50", "+10"
  detail: string;     // "≥ 15%" | "supplements (1)" | "recovery, fitness-tools (2)"
  color: 'amber' | 'rose' | 'emerald';
}
```

---

## Accessibility Checklist

- [x] `<h2>` for panel title (consistent with all other panels)
- [x] `<h3>` for section labels within the panel
- [x] `<span role="status">` on freshness chip — live region for screen readers
- [x] Contributing video count: `aria-label="Based on N videos"` on the count span
- [x] Rule color + text label — never color alone
- [x] No motion beyond what's in the motion policy (none here — panel is static data)
- [x] Color-only differentiation backed by text labels on all rule rows

---

## Responsive

Mobile-first. Category grid collapses to single column below `sm:`. Active influence list is always single-column (rows, not grid). Panel fits within the existing 2-column `lg:grid-cols-2` layout in page.tsx where the current analyst-panel lives.
