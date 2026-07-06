import { describe, it, expect } from 'vitest';
import {
  HEALTH_SEARCH_KEYWORDS,
  getAllKeywords,
  getCategoryForKeyword,
} from '../search-keywords.js';

const CATEGORIES = ['supplements', 'fitness-tools', 'recovery', 'sleep-wellness', 'weight-management'];

describe('HEALTH_SEARCH_KEYWORDS', () => {
  it('exposes exactly the five documented product categories', () => {
    expect(Object.keys(HEALTH_SEARCH_KEYWORDS).sort()).toEqual([...CATEGORIES].sort());
  });

  it('lists no category with an empty keyword set', () => {
    const emptyCategories = Object.values(HEALTH_SEARCH_KEYWORDS).filter((kws) => kws.length === 0);
    expect(emptyCategories).toEqual([]);
  });
});

describe('getAllKeywords', () => {
  it('flattens every category into a single string array', () => {
    const expected = Object.values(HEALTH_SEARCH_KEYWORDS).flat();
    expect(getAllKeywords()).toEqual(expected);
  });

  it('returns a count equal to the sum of per-category keyword counts', () => {
    const sum = Object.values(HEALTH_SEARCH_KEYWORDS).reduce((n, kws) => n + kws.length, 0);
    expect(getAllKeywords()).toHaveLength(sum);
  });

  it.each([
    ['supplements', 'collagen supplement'],
    ['fitness-tools', 'resistance bands'],
    ['recovery', 'tens unit'],
    ['sleep-wellness', 'weighted blanket'],
    ['weight-management', 'detox tea'],
  ])('includes a representative %s keyword (%s)', (_category, keyword) => {
    expect(getAllKeywords()).toContain(keyword);
  });
});

describe('getCategoryForKeyword', () => {
  it.each([
    ['collagen supplement', 'supplements'],
    ['resistance bands', 'fitness-tools'],
    ['tens unit', 'recovery'],
    ['weighted blanket', 'sleep-wellness'],
    ['detox tea', 'weight-management'],
  ])('maps %s to its owning category %s', (keyword, category) => {
    expect(getCategoryForKeyword(keyword)).toBe(category);
  });

  it('returns the general-health fallback for an unknown keyword', () => {
    expect(getCategoryForKeyword('quantum crystal healing')).toBe('general-health');
  });

  it('returns the general-health fallback for an empty string', () => {
    expect(getCategoryForKeyword('')).toBe('general-health');
  });

  it('is case-sensitive and does not match on differing case', () => {
    expect(getCategoryForKeyword('Collagen Supplement')).toBe('general-health');
  });

  it('requires an exact match and rejects surrounding whitespace', () => {
    expect(getCategoryForKeyword(' collagen supplement ')).toBe('general-health');
  });

  it('classifies every keyword from getAllKeywords into a real category', () => {
    const allClassified = getAllKeywords().every(
      (kw) => getCategoryForKeyword(kw) !== 'general-health',
    );
    expect(allClassified).toBe(true);
  });
});
