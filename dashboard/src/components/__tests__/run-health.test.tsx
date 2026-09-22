/**
 * @vitest-environment jsdom
 *
 * RunHealthPanel is the densest arithmetic in the dashboard — two independent
 * duration calculations, a relative-age label, a stage→colour lookup and two
 * `??` fallbacks — and it is what an operator looks at first when a run goes
 * wrong. None of it had ever executed under test.
 *
 * Time is frozen so the elapsed/age labels are deterministic. The clock and
 * date strings rendered from `toLocaleTimeString`/`toLocaleDateString` are
 * deliberately not asserted on: they vary with the runner's locale and TZ.
 */

import { render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LastRun } from '@/lib/state-reader';
import { RunHealthPanel } from '@/components/run-health';

const NOW = new Date('2026-09-22T12:00:00.000Z');

function run(overrides: Partial<LastRun> = {}): LastRun {
  return {
    timestamp: '2026-09-22T11:00:00.000Z',
    productsFound: 5,
    videosProduced: 3,
    errors: [],
    currentStage: 'done',
    stageStartedAt: '2026-09-22T11:30:00.000Z',
    ...overrides,
  };
}

/** The live/completed/failed pill in the panel header. */
function headerBadge(container: HTMLElement): string {
  return container.querySelector('.border-b span')!.textContent!;
}

/** The big number above a caption in the metrics grid. */
function metric(caption: string): string {
  return screen.getByText(caption).parentElement!.firstElementChild!.textContent!;
}

/** The stage pill, which sits above its own "active stage"/"last stage" caption. */
function stagePill(caption: string): string {
  return screen.getByText(caption).previousElementSibling!.textContent!;
}

/** The relative-age line, second of the three <p> in the "started" column. */
function startedAgo(): string {
  return screen.getByText('started').parentElement!.children[1]!.textContent!;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
});

afterEach(() => {
  vi.useRealTimers();
});

describe('RunHealthPanel', () => {
  // ─── Empty state ───────────────────────────────────────────────────────────

  it('says no runs are recorded when there is no last run', () => {
    render(<RunHealthPanel lastRun={null} liveRunning={false} />);

    expect(screen.getByText('No runs recorded yet.')).toBeDefined();
  });

  // ─── Header badge ──────────────────────────────────────────────────────────

  it('flags a live run in the header', () => {
    const { container } = render(<RunHealthPanel lastRun={run()} liveRunning />);

    expect(headerBadge(container)).toBe('Live');
  });

  it('flags a finished run that recorded errors as failed', () => {
    const { container } = render(
      <RunHealthPanel lastRun={run({ currentStage: 'failed' })} liveRunning={false} />,
    );

    expect(headerBadge(container)).toBe('Failed');
  });

  it('flags a finished run that reached the done stage as completed', () => {
    const { container } = render(
      <RunHealthPanel lastRun={run({ currentStage: 'done' })} liveRunning={false} />,
    );

    expect(headerBadge(container)).toBe('Completed');
  });

  // FINDING (not a fix — the replacement copy is a product decision): a run
  // killed mid-stage leaves `currentStage` at that stage while the lock's PID
  // goes dead, so `liveRunning` is false and the header reads "Completed" for
  // a run that never finished. Only the stage pill hints otherwise. Pinned so
  // a future change to that copy is deliberate.
  it('currently labels a run interrupted mid-stage as completed', () => {
    const { container } = render(
      <RunHealthPanel lastRun={run({ currentStage: 'video' })} liveRunning={false} />,
    );

    expect(headerBadge(container)).toBe('Completed');
  });

  // ─── Stage pill ────────────────────────────────────────────────────────────

  it('names the stage a live run is working in', () => {
    render(<RunHealthPanel lastRun={run({ currentStage: 'research' })} liveRunning />);

    expect(stagePill('active stage')).toBe('Research');
  });

  it('falls back to the done stage when the run recorded none', () => {
    render(
      <RunHealthPanel lastRun={run({ currentStage: undefined })} liveRunning={false} />,
    );

    expect(stagePill('last stage')).toBe('Done');
  });

  // ─── Elapsed ───────────────────────────────────────────────────────────────

  it('measures a live run from the moment its current stage started', () => {
    render(
      <RunHealthPanel
        lastRun={run({ stageStartedAt: '2026-09-22T11:57:30.000Z' })}
        liveRunning
      />,
    );

    expect(metric('elapsed')).toBe('2m 30s');
  });

  it('spells out hours, minutes and seconds for a long stage', () => {
    render(
      <RunHealthPanel
        lastRun={run({ stageStartedAt: '2026-09-22T09:56:56.000Z' })}
        liveRunning
      />,
    );

    expect(metric('elapsed')).toBe('2h 3m 4s');
  });

  it('drops the minute segment for a stage under a minute old', () => {
    render(
      <RunHealthPanel
        lastRun={run({ stageStartedAt: '2026-09-22T11:59:18.000Z' })}
        liveRunning
      />,
    );

    expect(metric('elapsed')).toBe('42s');
  });

  it('measures a finished run from its timestamp to its last stage start', () => {
    render(
      <RunHealthPanel
        lastRun={run({
          timestamp: '2026-09-22T11:00:00.000Z',
          stageStartedAt: '2026-09-22T11:05:30.000Z',
        })}
        liveRunning={false}
      />,
    );

    expect(metric('elapsed')).toBe('5m 30s');
  });

  it('refuses to show a negative duration', () => {
    render(
      <RunHealthPanel
        lastRun={run({
          timestamp: '2026-09-22T11:05:00.000Z',
          stageStartedAt: '2026-09-22T11:00:00.000Z',
        })}
        liveRunning={false}
      />,
    );

    expect(metric('elapsed')).toBe('—');
  });

  it('shows no duration when the run never recorded a stage start', () => {
    render(
      <RunHealthPanel
        lastRun={run({ stageStartedAt: undefined })}
        liveRunning={false}
      />,
    );

    expect(metric('elapsed')).toBe('—');
  });

  // FINDING (not a fix — the data to fix it does not exist in last-run.json):
  // run-pipeline.ts's terminal write sets `timestamp` and `stageStartedAt` from
  // two adjacent `new Date()` calls, so the "run time" of every completed run
  // renders as 0s. `timestamp` is rewritten at every heartbeat and is not the
  // run start the renderer assumes it is.
  it('renders 0s of run time for a run written by the terminal heartbeat', () => {
    render(
      <RunHealthPanel
        lastRun={run({
          timestamp: '2026-09-22T11:30:00.000Z',
          stageStartedAt: '2026-09-22T11:30:00.000Z',
        })}
        liveRunning={false}
      />,
    );

    expect(metric('elapsed')).toBe('0s');
  });

  it('captions the duration as stage time while the run is live', () => {
    render(<RunHealthPanel lastRun={run()} liveRunning />);

    expect(screen.getByText('in stage')).toBeDefined();
  });

  it('captions the duration as run time once the run has finished', () => {
    render(<RunHealthPanel lastRun={run()} liveRunning={false} />);

    expect(screen.getByText('run time')).toBeDefined();
  });

  // ─── Success / fail counts ─────────────────────────────────────────────────

  it('prefers an explicit success count over the videos-produced tally', () => {
    render(
      <RunHealthPanel
        lastRun={run({ successCount: 7, videosProduced: 3 })}
        liveRunning={false}
      />,
    );

    expect(metric('successful')).toBe('7');
  });

  it('falls back to videos produced when no success count was recorded', () => {
    render(
      <RunHealthPanel
        lastRun={run({ successCount: undefined, videosProduced: 3 })}
        liveRunning={false}
      />,
    );

    expect(metric('successful')).toBe('3');
  });

  // A recorded zero is a real result, not a missing one — `?? ` not `||`.
  it('keeps a recorded success count of zero', () => {
    render(
      <RunHealthPanel
        lastRun={run({ successCount: 0, videosProduced: 3 })}
        liveRunning={false}
      />,
    );

    expect(metric('successful')).toBe('0');
  });

  it('falls back to the error count when no fail count was recorded', () => {
    render(
      <RunHealthPanel
        lastRun={run({ failCount: undefined, errors: ['a', 'b'] })}
        liveRunning={false}
      />,
    );

    expect(metric('failed')).toBe('2');
  });

  it('keeps a recorded fail count of zero', () => {
    render(
      <RunHealthPanel
        lastRun={run({ failCount: 0, errors: ['a', 'b'] })}
        liveRunning={false}
      />,
    );

    expect(metric('failed')).toBe('0');
  });

  // ─── Relative age ──────────────────────────────────────────────────────────

  it('calls a run started seconds ago just now', () => {
    render(
      <RunHealthPanel
        lastRun={run({ timestamp: '2026-09-22T11:59:30.000Z' })}
        liveRunning
      />,
    );

    expect(startedAgo()).toBe('just now');
  });

  it('reports sub-hour age in minutes', () => {
    render(
      <RunHealthPanel
        lastRun={run({ timestamp: '2026-09-22T11:15:00.000Z' })}
        liveRunning
      />,
    );

    expect(startedAgo()).toBe('45m ago');
  });

  it('reports sub-day age in hours', () => {
    render(
      <RunHealthPanel
        lastRun={run({ timestamp: '2026-09-22T09:00:00.000Z' })}
        liveRunning
      />,
    );

    expect(startedAgo()).toBe('3h ago');
  });

  it('reports age beyond a day in days', () => {
    render(
      <RunHealthPanel
        lastRun={run({ timestamp: '2026-09-20T12:00:00.000Z' })}
        liveRunning
      />,
    );

    expect(startedAgo()).toBe('2d ago');
  });
});
