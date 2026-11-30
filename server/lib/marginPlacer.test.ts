import { beforeEach, describe, expect, it } from 'vitest';
import { openDb, closeDb } from '../db.ts';
import * as garden from '../garden.ts';
import * as sources from '../sources.ts';
import * as margins from '../margins.ts';
import { applyPlacement, unitsOf, placeSource, type BatchContext } from './marginPlacer.ts';
import type { AiClient } from '../agents/oneshot.ts';

beforeEach(() => { closeDb(); openDb(':memory:'); });

const para = (lead: string) => `${lead} ${'and so on and on, going round the same thought again '.repeat(10)}`.trim();
const TEXT = [para('First paragraph of my own thinking about paths and walking.'), para('Second paragraph about benches as a kind of clock.'), para('Third paragraph, an aside about nothing in particular.')].join('\n\n');

function setup() {
  const sec = garden.createSection({ parentId: null, title: 'Philosophy' }, garden.writerCtx());
  const entry = garden.createEntry({ sectionId: sec.id, title: 'Paths', bodyMd: 'A path is made by use.' }, garden.writerCtx());
  const src = sources.createSource({ kind: 'mine', title: 'Walking', textMd: TEXT, origin: 'paste', writtenOn: '2026-01-02' }).source;
  const units = unitsOf(src.id, TEXT);
  const ctx: BatchContext = {
    units: new Map(units.map((u, i) => [`u${i + 1}`, u])), entries: new Map([['e1', entry.id]]), sections: new Map([['s1', sec.id]]), ownEntries: new Map(), earlier: new Map(),
  };
  return { sec, entry, src, units, ctx };
}

describe('placing their own writing', () => {
  it('cuts a source into units that are exact slices of it', () => {
    const { src, units } = setup();
    expect(units).toHaveLength(3);
    for (const u of units) expect(TEXT.slice(u.start, u.end)).toBe(u.text);
    expect(sources.getSourceText(src.id)).toBe(TEXT);
  });

  it('places a unit beside an entry, starts an own idea, and keeps the words only in the source', () => {
    const { entry, src, units, ctx } = setup();
    const r = applyPlacement({ placements: [
      { unit: 'u1', kind: 'entry', entry: 'e1', gist: 'The path knows the way' },
      { unit: 'u2', kind: 'idea', newIdea: { title: 'Benches as clocks', section: 's1' }, gist: 'Benches' },
      { unit: 'u3', kind: 'none', gist: 'An aside' },
    ] }, ctx, src.id, '2026-01-02', null);
    expect(r).toMatchObject({ placed: 1, ideas: 1, unplaced: 1, ignored: 0 });
    const notes = margins.listMargins();
    expect(notes.find((n) => n.entryId === entry.id)!.text).toBe(units[0]!.text);
    expect(margins.listOwnEntries()[0]!.title).toBe('Benches as clocks');
    expect(margins.listOwnEntries()[0]!.notes).toHaveLength(1);
  });

  it('ignores invented ids and still gives every unit a home, exactly once', () => {
    const { src, units, ctx } = setup();
    const r = applyPlacement({ placements: [
      { unit: 'u1', kind: 'entry', entry: 'e999', gist: 'x' },
      { unit: 'u1', kind: 'entry', entry: 'e1', gist: 'duplicate answer for the same unit' },
      { unit: 'u77', kind: 'entry', entry: 'e1', gist: 'a unit that does not exist' },
    ] }, ctx, src.id, '2026-01-02', null);
    expect(r.ignored).toBe(2);
    expect(margins.listMargins()).toHaveLength(units.length);
    expect(margins.listMargins().every((n) => n.entryId === null)).toBe(true); // e999 was not real, so unplaced
  });

  it('marks an earlier note superseded only by one dated no earlier', () => {
    const { entry, src, ctx } = setup();
    const old = sources.createSource({ kind: 'mine', title: 'Old', textMd: 'Old thinking that is long enough to be a unit of text here.', origin: 'paste', writtenOn: '2025-01-01' }).source;
    const oldUnit = unitsOf(old.id, sources.getSourceText(old.id)!)[0]!;
    const oldId = margins.addMargin({ turnId: null, sourceId: old.id, unit: oldUnit, entryId: entry.id, ownEntryId: null, sectionHintId: null, gist: 'old' })!;
    ctx.earlier.set('m1', { id: oldId, date: '2025-01-01' });
    const r = applyPlacement({ placements: [{ unit: 'u1', kind: 'entry', entry: 'e1', gist: 'new view', supersedes: ['m1'] }] }, ctx, src.id, '2026-01-02', null);
    expect(r.superseded).toBe(1);
    expect(margins.listMargins().find((n) => n.sourceId === old.id)!.stance).toBe('earlier');
  });

  it('does not place the same passages twice', async () => {
    const { src } = setup();
    let calls = 0;
    const ai: AiClient = { text: async () => '', json: async (_p, schema) => { calls += 1; return schema.parse({ placements: [{ unit: 'u1', kind: 'none', gist: 'g' }, { unit: 'u2', kind: 'none', gist: 'g' }, { unit: 'u3', kind: 'none', gist: 'g' }] }); } };
    const embed = { passages: async (t: string[]) => t.map(() => new Float32Array(384)), query: async () => new Float32Array(384) };
    await placeSource(src.id, { turnId: null, ai, embed });
    await placeSource(src.id, { turnId: null, ai, embed });
    expect(calls).toBe(1);
  });

  it('an undone placement turn archives its notes and ideas and keeps the source', () => {
    const { src, units, ctx } = setup();
    const turn = garden.createTurn({ kind: 'margin' });
    applyPlacement({ placements: [{ unit: 'u2', kind: 'idea', newIdea: { title: 'An idea' }, gist: 'g' }] }, ctx, src.id, '2026-01-02', turn.id);
    expect(margins.listMargins().length).toBe(units.length);
    margins.undoPlacementTurn(turn.id);
    expect(margins.listMargins()).toHaveLength(0);
    expect(margins.listOwnEntries()).toHaveLength(0);
    expect(sources.getSourceText(src.id)).toBe(TEXT);
  });
});
