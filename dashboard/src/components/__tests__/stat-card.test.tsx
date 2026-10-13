/**
 * @vitest-environment jsdom
 *
 * StatCard's whole content is two colour lookups and one conditional, and the
 * lookups are keyed by a prop. Unlike `ProductTable`'s status the key here is a
 * closed union with a default and all six call sites in `page.tsx` pass a
 * literal, so a prototype key is not reachable through the type — but the card
 * has no fallback at all, so if a seventh colour is ever added to the union
 * without being added to both maps the class name becomes `undefined`
 * silently. These tests pin that both maps cover the union exactly.
 */

import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { StatCard } from '@/components/stat-card';

const COLORS = ['emerald', 'blue', 'amber', 'rose', 'purple', 'cyan'] as const;

function card(container: HTMLElement): HTMLElement {
  return container.firstElementChild as HTMLElement;
}

function valueEl(container: HTMLElement): HTMLElement {
  const el = container.querySelector('p.text-3xl');
  if (!el) throw new Error('no value rendered');
  return el as HTMLElement;
}

describe('content', () => {
  it('renders the label', () => {
    render(<StatCard label="Products Found" value={12} />);

    expect(screen.getByText('Products Found')).toBeTruthy();
  });

  it('renders a numeric value', () => {
    const { container } = render(<StatCard label="x" value={0} />);

    expect(valueEl(container).textContent).toBe('0');
  });

  it('renders a string value', () => {
    const { container } = render(<StatCard label="x" value="n/a" />);

    expect(valueEl(container).textContent).toBe('n/a');
  });

  it('renders the sub-label when given', () => {
    render(<StatCard label="x" value={1} sub="since midnight" />);

    expect(screen.getByText('since midnight')).toBeTruthy();
  });

  it('omits the sub-label element entirely when not given', () => {
    const { container } = render(<StatCard label="x" value={1} />);

    expect(container.querySelector('p.text-xs')).toBeNull();
  });
});

describe('colour lookups', () => {
  it('defaults to emerald', () => {
    const { container } = render(<StatCard label="x" value={1} />);

    expect(card(container).className).toContain('border-emerald-500/30');
  });

  it.each(COLORS)('resolves a border style for %s', (color) => {
    const { container } = render(<StatCard label="x" value={1} color={color} />);

    expect(card(container).className).toContain(`border-${color}-500/30`);
  });

  it.each(COLORS)('resolves a text style for %s', (color) => {
    const { container } = render(<StatCard label="x" value={1} color={color} />);

    expect(valueEl(container).className).toContain(`text-${color}-400`);
  });

  // The failure mode a missing map entry produces: `${undefined}` splices the
  // literal string "undefined" into the class list. Asserted across the whole
  // union so adding a colour to the type without both maps fails here.
  it.each(COLORS)('leaves no undefined in the class list for %s', (color) => {
    const { container } = render(<StatCard label="x" value={1} color={color} />);

    expect(`${card(container).className} ${valueEl(container).className}`).not.toContain(
      'undefined',
    );
  });
});
