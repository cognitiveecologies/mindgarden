import { describe, expect, it } from 'vitest';
import { buildDocPlan } from './googleExport.ts';
import type { GardenEntry, GardenSection } from '../../shared/types.ts';

const sec = (id: string, parentId: string | null, title: string): GardenSection => ({ id, parentId, title, introMd: '', sortOrder: 0, archivedAt: null });
const entry = (id: string, sectionId: string, title: string, over: Partial<GardenEntry> = {}): GardenEntry => ({
  id, sectionId, title, bodyMd: `Body of ${title}.`, authors: [], concepts: [], references: [], turnIds: [], eraStart: 1945, eraEnd: 1945, eraLabel: 'Pastoral poetry', timeless: false,
  sortOrder: 0, createdAt: '', updatedAt: '', archivedAt: null, ...over,
});

describe('the Google Doc export plan', () => {
  const plan = buildDocPlan([sec('a', null, 'Philosophy'), sec('b', 'a', 'Pastoral poetry')], [entry('e1', 'b', 'Clare', { authors: ['Clare'], references: [{ text: 'The Village Minstrel (1945)', author: null, title: null, year: null }] })], '2026-10-02');

  it('starts with a title and styles domains and entries as headings', () => {
    expect(plan.text.startsWith('The Mind Garden — 2026-10-02\n')).toBe(true);
    const styled = plan.paragraphs.map((p) => [plan.text.slice(p.start - 1, p.end - 1), p.style]);
    expect(styled).toEqual([
      ['The Mind Garden — 2026-10-02', 'TITLE'], ['Philosophy', 'HEADING_1'], ['Pastoral poetry', 'HEADING_2'], ['Clare', 'HEADING_3'],
    ]);
  });
  it('carries the entry text, era, thinkers and sources', () => {
    expect(plan.text).toContain('Body of Clare.');
    expect(plan.text).toContain('Pastoral poetry, 1945 · Thinkers: Clare');
    expect(plan.text).toContain('Source: The Village Minstrel (1945)');
  });
  it('has heading ranges that never run past the text', () => {
    for (const p of plan.paragraphs) expect(p.end - 1).toBeLessThanOrEqual(plan.text.length);
  });
});
