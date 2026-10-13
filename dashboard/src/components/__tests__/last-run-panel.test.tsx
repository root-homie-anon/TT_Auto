/**
 * @vitest-environment jsdom
 *
 * LastRunPanel owns `timeAgo` — the only relative-time arithmetic in the
 * dashboard — and the errors-present/absent split that drives four separate
 * class names and the status wording. `timeAgo` reads `Date.now()`, so the
 * clock is fixed with fake timers rather than asserted loosely; the boundaries
 * between its four units are where an off-by-one lives.
 */

import { render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LastRun } from '@/lib/state-reader';
import { LastRunPanel } from '@/components/last-run-panel';

const NOW = new Date('2026-09-20T12:00:00.000Z');

function run(overrides: Partial<LastRun> = {}): LastRun {
  return {
    timestamp: NOW.toISOString(),
    productsFound: 5,
    videosProduced: 3,
    errors: [],
    ...overrides,
  };
}

/** `timestamp` set `ms` before the frozen clock. */
function msAgo(ms: number): string {
  return new Date(NOW.getTime() - ms).toISOString();
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
});

afterEach(() => {
  vi.useRealTimers();
});

describe('no run yet', () => {
  it('says so rather than rendering zeroes that look like a failed run', () => {
    render(<LastRunPanel lastRun={null} />);

    expect(screen.getByText('No runs yet')).toBeTruthy();
  });

  it('renders no status pill', () => {
    const { container } = render(<LastRunPanel lastRun={null} />);

    expect(container.querySelector('span.rounded-full')).toBeNull();
  });
});

describe('timeAgo', () => {
  function relative(timestamp: string): string {
    const { container } = render(<LastRunPanel lastRun={run({ timestamp })} />);
    const spans = container.querySelectorAll('div.justify-between > span');
    return spans[spans.length - 1].textContent!;
  }

  it('says just now under a minute', () => {
    expect(relative(msAgo(59_000))).toBe('just now');
  });

  it('switches to minutes exactly at one minute', () => {
    expect(relative(msAgo(MINUTE))).toBe('1m ago');
  });

  it('still reports minutes at 59 minutes', () => {
    expect(relative(msAgo(59 * MINUTE))).toBe('59m ago');
  });

  it('switches to hours exactly at one hour', () => {
    expect(relative(msAgo(HOUR))).toBe('1h ago');
  });

  it('still reports hours at 23 hours', () => {
    expect(relative(msAgo(23 * HOUR))).toBe('23h ago');
  });

  it('switches to days exactly at 24 hours', () => {
    expect(relative(msAgo(DAY))).toBe('1d ago');
  });

  it('floors partial days rather than rounding up', () => {
    expect(relative(msAgo(DAY + 23 * HOUR))).toBe('1d ago');
  });
});

describe('a clean run', () => {
  it('reports success', () => {
    render(<LastRunPanel lastRun={run({ errors: [] })} />);

    expect(screen.getByText('Success')).toBeTruthy();
  });

  it('renders the error count in the muted style, not the alarming one', () => {
    const { container } = render(<LastRunPanel lastRun={run({ errors: [] })} />);

    expect(container.querySelector('p.text-gray-500.text-2xl, p.text-2xl.text-gray-500')).toBeTruthy();
  });

  it('renders no error rows', () => {
    const { container } = render(<LastRunPanel lastRun={run({ errors: [] })} />);

    expect(container.querySelectorAll('div.text-rose-300').length).toBe(0);
  });
});

describe('a run with errors', () => {
  it('says completed with errors rather than success', () => {
    render(<LastRunPanel lastRun={run({ errors: ['boom'] })} />);

    expect(screen.getByText('Completed with errors')).toBeTruthy();
  });

  it('renders one row per error', () => {
    const { container } = render(<LastRunPanel lastRun={run({ errors: ['a', 'b'] })} />);

    expect(container.querySelectorAll('div.text-rose-300').length).toBe(2);
  });

  it('borders the panel in rose', () => {
    const { container } = render(<LastRunPanel lastRun={run({ errors: ['boom'] })} />);

    expect((container.firstElementChild as HTMLElement).className).toContain('border-rose-500/30');
  });
});

describe('the counts', () => {
  it('renders products found', () => {
    render(<LastRunPanel lastRun={run({ productsFound: 7, videosProduced: 0 })} />);

    expect(screen.getByText('7')).toBeTruthy();
  });

  it('renders videos produced', () => {
    render(<LastRunPanel lastRun={run({ productsFound: 0, videosProduced: 4 })} />);

    expect(screen.getByText('4')).toBeTruthy();
  });
});
