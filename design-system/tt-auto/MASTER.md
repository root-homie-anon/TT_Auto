# TT Auto Dashboard — Design System Master

**Status:** Established from existing panels (A4, C4). Source of truth for all dashboard components.

---

## Visual Baseline

**Style:** Dark Mode / Operator Monitoring Panel — dense, instrumental, no decoration
**Background:** `bg-gray-950` (page), `bg-gray-900/50` (panels)
**Border:** `border border-gray-800`
**Panel shape:** `rounded-xl overflow-hidden`

---

## Color Semantics

| Meaning | Color token | Usage |
|---|---|---|
| Good / active / success | emerald-400/500 | High-perf categories, success counts, positive state |
| Warning / pilot / partial | amber-400/500 | Pilot mode badge, caution states |
| Error / avoid / danger | rose-400/500 | Avoid categories, errors, stale signal chip |
| Info / running | blue-400/500 | Research stage, info states |
| In-progress / live | cyan-400/500 | Live run indicator, elapsed, in-progress |
| Neutral / gated | gray-400/500/600 | Muted labels, empty states, inactive |

## Color Construction Pattern (pills / chips)

```
bg-{color}-500/15 text-{color}-400 border border-{color}-500/20
```

Example: `bg-emerald-500/15 text-emerald-400 border border-emerald-500/20`

---

## Typography

| Role | Classes |
|---|---|
| Panel heading (h2) | `text-lg font-semibold text-gray-200` |
| Section heading (h3) | `text-xs text-gray-500 uppercase tracking-wide` |
| Body / value | `text-sm text-gray-300` |
| Muted meta / labels | `text-xs text-gray-500` |
| Large metric | `text-2xl font-bold tabular-nums` |
| Empty state | `text-sm text-gray-500` |

---

## Panel Anatomy

```
rounded-xl border border-gray-800 bg-gray-900/50 overflow-hidden
├── Header: p-4 border-b border-gray-800 flex items-center justify-between
│   ├── h2 (panel title) — text-lg font-semibold text-gray-200
│   └── Chip / timestamp — text-xs text-gray-500
└── Body: p-4 space-y-4
    ├── Section (h3 + content)
    └── Dividers: border-t border-gray-800/60
```

---

## Freshness Chip Variants

| State | Classes |
|---|---|
| Fresh | `bg-emerald-500/15 text-emerald-400 border border-emerald-500/20` |
| Stale (>14d) | `bg-rose-500/15 text-rose-400 border border-rose-500/20` |
| Insufficient data (<3 videos) | `bg-amber-500/15 text-amber-400 border border-amber-500/20` |
| No data (null) | — (omit chip; show empty state) |

---

## Animation Policy

Only one animation permitted: the Live indicator ping-pulse.
```tsx
<span className="animate-ping motion-reduce:animate-none ..." />
```
All other transitions: `transition-colors duration-150` for interactive hover states only.

---

## Accessibility Conventions

- Panel title: `<h2>` (one per panel, page has `<h1>` in header)
- Section labels within a panel: `<h3>` (screen-reader navigable)
- Status chips that reflect live state: `<span role="status">`
- Counts with screen-reader context: `aria-label="Based on N videos"`
- Color + text/icon together — never color alone as the sole signal
- Heading hierarchy: h1 (page) → h2 (panel) → h3 (section within panel)
