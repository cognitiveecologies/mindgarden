import { describe, expect, it } from 'vitest';
import { chooseFeatured, PER_SECTION } from './quoteFeature.ts';
import type { Quote } from '../../shared/types.ts';

const q = (n: number): Quote => ({ id: `q${n}`, text: `quote ${n}`, author: null, work: null, locator: null, sourceId: null, createdAt: '' });
const cands = [q(1), q(2), q(3), q(4), q(5)];

describe('choosing featured quotes', () => {
  it('picks only by the numbers it was shown', () => {
    expect(chooseFeatured(cands, [3, 1]).map((x) => x.id)).toEqual(['q3', 'q1']);
  });
  it('ignores numbers that were never offered, repeats and non-integers', () => {
    expect(chooseFeatured(cands, [0, 9, 2, 2, 1.5, -1]).map((x) => x.id)).toEqual(['q2']);
  });
  it('shows at most a few', () => {
    expect(chooseFeatured(cands, [1, 2, 3, 4, 5])).toHaveLength(PER_SECTION);
  });
  it('may choose nothing', () => {
    expect(chooseFeatured(cands, [])).toEqual([]);
    expect(chooseFeatured(cands, undefined)).toEqual([]);
  });
});

import { isFeaturable } from './quoteFeature.ts';
describe('what may be featured under a section', () => {
  it('excludes highlights kept for their writing, except a line that stands alone', () => {
    expect(isFeaturable({ role: 'idea', techniques: [] })).toBe(true);
    expect(isFeaturable({ role: null, techniques: [] })).toBe(true); // unread: not excluded
    expect(isFeaturable({ role: 'craft', techniques: ['imagery & description'] })).toBe(false);
    expect(isFeaturable({ role: 'craft', techniques: ['the line that stands alone'] })).toBe(true);
  });
});
