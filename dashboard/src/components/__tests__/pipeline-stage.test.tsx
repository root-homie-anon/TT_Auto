/**
 * @vitest-environment jsdom
 *
 * PipelineStages turns the queue's status histogram into six proportional bar
 * segments plus a failure line. Two things in it are load-bearing and were
 * never exercised: the denominator (every bar width divides by it) and the
 * failure line, which is the only place the panel admits a product is stuck.
 */

import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { PipelineStages } from '@/components/pipeline-stage';

/** Widths of the rendered bar segments, in render order. */
function barWidths(container: HTMLElement): string[] {
  const bar = container.querySelector('.h-3')!;
  return Array.from(bar.children).map((el) => (el as HTMLElement).style.width);
}

/** The number shown above a stage tile's caption. */
function tileCount(caption: string): string {
  return screen.getByText(caption).previousElementSibling!.textContent!;
}

describe('PipelineStages', () => {
  it('shows every stage at zero for an empty queue', () => {
    render(<PipelineStages counts={{}} />);

    expect(tileCount('Queued')).toBe('0');
  });

  it('draws no bar segments for an empty queue', () => {
    const { container } = render(<PipelineStages counts={{}} />);

    expect(barWidths(container)).toEqual([]);
  });

  it('sizes each bar segment as its share of the whole queue', () => {
    const { container } = render(
      <PipelineStages counts={{ queued: 1, posted: 3 }} />,
    );

    expect(barWidths(container)).toEqual(['25%', '75%']);
  });

  it('omits a bar segment for a stage with no products', () => {
    const { container } = render(<PipelineStages counts={{ posted: 4 }} />);

    expect(barWidths(container)).toEqual(['100%']);
  });

  it('counts failed products in the denominator so the bars stay honest', () => {
    const { container } = render(
      <PipelineStages counts={{ queued: 1, video_failed: 1 }} />,
    );

    expect(barWidths(container)).toEqual(['50%']);
  });

  it('reports products stuck in assets_failed', () => {
    render(<PipelineStages counts={{ queued: 1, assets_failed: 3 }} />);

    expect(screen.getByText('3 failed')).toBeDefined();
  });

  it('reports products stuck in script_failed', () => {
    render(<PipelineStages counts={{ queued: 1, script_failed: 2 }} />);

    expect(screen.getByText('2 failed')).toBeDefined();
  });

  it('reports products stuck in video_failed', () => {
    render(<PipelineStages counts={{ queued: 1, video_failed: 5 }} />);

    expect(screen.getByText('5 failed')).toBeDefined();
  });

  it('sums the three failure statuses into one total', () => {
    render(
      <PipelineStages
        counts={{ assets_failed: 1, script_failed: 2, video_failed: 3 }}
      />,
    );

    expect(screen.getByText('6 failed')).toBeDefined();
  });

  it('omits the failure line when nothing has failed', () => {
    render(<PipelineStages counts={{ queued: 2, posted: 1 }} />);

    expect(screen.queryByText(/failed$/)).toBeNull();
  });

  // dead_letter is the terminal, operator-owned state and has its own panel;
  // check-queue.ts:39 defines "failed" as the three retryable stages only.
  it('leaves dead-lettered products out of the failure line', () => {
    render(<PipelineStages counts={{ queued: 1, dead_letter: 4 }} />);

    expect(screen.queryByText(/failed$/)).toBeNull();
  });
});
