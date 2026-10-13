/**
 * @vitest-environment jsdom
 *
 * ErrorLog owns three things no lib module does: the render-nothing guard for
 * an empty list, the newest-first reversal, and the 12-character truncation of
 * the product id. The reversal is done with `[...errors].reverse()` rather than
 * `errors.reverse()`, which matters because the latter would mutate the array
 * the caller owns — `page.tsx` passes the same list to the error count.
 */

import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { PipelineError } from '@/lib/state-reader';
import { ErrorLog } from '@/components/error-log';

function err(overrides: Partial<PipelineError> = {}): PipelineError {
  return {
    agent: 'researcher',
    timestamp: '2026-09-20T12:00:00.000Z',
    message: 'something went wrong',
    ...overrides,
  };
}

/** Error messages in render order. */
function messages(container: HTMLElement): string[] {
  return Array.from(container.querySelectorAll('p.text-sm')).map((p) => p.textContent!);
}

describe('the empty guard', () => {
  it('renders nothing at all for an empty list', () => {
    const { container } = render(<ErrorLog errors={[]} />);

    expect(container.firstChild).toBeNull();
  });
});

describe('the heading', () => {
  it('counts the errors', () => {
    render(<ErrorLog errors={[err(), err()]} />);

    expect(screen.getByText('Errors (2)')).toBeTruthy();
  });
});

describe('ordering', () => {
  it('renders newest last-in-the-array first', () => {
    const errors = [err({ message: 'oldest' }), err({ message: 'newest' })];

    const { container } = render(<ErrorLog errors={errors} />);

    expect(messages(container)).toEqual(['newest', 'oldest']);
  });

  // The copy before the reverse is the load-bearing part: `page.tsx` renders
  // the count from the same array, so an in-place reverse would reorder the
  // caller's list as a side effect of rendering.
  it('does not mutate the array it was given', () => {
    const errors = [err({ message: 'first' }), err({ message: 'second' })];

    render(<ErrorLog errors={errors} />);

    expect(errors.map((e) => e.message)).toEqual(['first', 'second']);
  });
});

describe('the product id', () => {
  it('truncates a long id to twelve characters with an ellipsis', () => {
    render(<ErrorLog errors={[err({ productId: 'abcdefghijklmnopqrstuvwxyz' })]} />);

    expect(screen.getByText('abcdefghijkl...')).toBeTruthy();
  });

  // `slice` does not pad, so a shorter id renders whole — but still with the
  // trailing ellipsis, which is the honest description of what the code does
  // rather than what it might be assumed to do.
  it('renders a short id whole', () => {
    render(<ErrorLog errors={[err({ productId: 'shop-1' })]} />);

    expect(screen.getByText('shop-1...')).toBeTruthy();
  });

  it('omits the id element when the error carries no productId', () => {
    const { container } = render(<ErrorLog errors={[err({ productId: undefined })]} />);

    expect(container.querySelector('span.text-gray-600')).toBeNull();
  });
});

describe('the agent', () => {
  it('renders the agent name', () => {
    render(<ErrorLog errors={[err({ agent: 'scriptwriter' })]} />);

    expect(screen.getByText('scriptwriter')).toBeTruthy();
  });
});
