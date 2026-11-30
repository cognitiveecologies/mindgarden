import { describe, expect, it } from 'vitest';
import { applyThemes, chronological } from './views.ts';
import type { GardenEntry } from '../../shared/types.ts';

const e = (id: string, start: number | null, over: Partial<GardenEntry> = {}): GardenEntry => ({
  id, sectionId: 's', title: id, bodyMd: 'x', authors: [], concepts: [], references: [], turnIds: [], eraStart: start, eraEnd: start, eraLabel: null, timeless: false,
  sortOrder: 0, createdAt: '', updatedAt: '', archivedAt: null, ...over,
});

describe('the chronological view', () => {
  it('orders by when the idea happened, BCE before CE, and groups into periods', () => {
    const periods = chronological([e('darwin', 1859), e('plato', -375), e('kant', 1781), e('now', 2015), e('aquinas', 1270)]);
    expect(periods.map((p) => p.key)).toEqual(['antiquity', 'medieval', 'c18', 'c19', 'c21']);
    expect(periods[0]!.entryIds).toEqual(['plato']);
    expect(periods.find((p) => p.key === 'c18')!.entryIds).toEqual(['kant']);
  });
  it('puts timeless and undated entries last, and leaves empty periods out', () => {
    const periods = chronological([e('math', null, { timeless: true }), e('unknown', null), e('plato', -375)]);
    expect(periods.map((p) => p.key)).toEqual(['antiquity', 'timeless', 'undated']);
  });
  it('sorts entries within a period by year', () => {
    const periods = chronological([e('b', 1950), e('a', 1905), e('c', 1990)]);
    expect(periods.flatMap((p) => p.entryIds)).toEqual(['a', 'b', 'c']);
  });
});

describe('the themes view only places what exists', () => {
  const ids = { entries: new Map([['e1', 'real-1'], ['e2', 'real-2'], ['e3', 'real-3']]), own: new Map([['o1', 'own-1']]) };
  it('keeps real ids, drops invented ones, and drops a thread with fewer than two things in it', () => {
    const s = applyThemes({ threads: [
      { title: 'Embodiment', intro: 'i', entries: ['e1', 'e2', 'e99'], ownIdeas: ['o1', 'o9'] },
      { title: 'Lonely', intro: 'i', entries: ['e3', 'e77'] },
    ] }, ids);
    expect(s.threads).toHaveLength(1);
    expect(s.threads[0]!.entryIds).toEqual(['real-1', 'real-2']);
    expect(s.threads[0]!.ownEntryIds).toEqual(['own-1']);
  });
  it('lets an entry belong to several threads', () => {
    const s = applyThemes({ threads: [{ title: 'A', intro: '', entries: ['e1', 'e2'] }, { title: 'B', intro: '', entries: ['e1', 'e3'] }] }, ids);
    expect(s.threads.map((t) => t.entryIds)).toEqual([['real-1', 'real-2'], ['real-1', 'real-3']]);
  });
});
