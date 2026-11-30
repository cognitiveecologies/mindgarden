import { beforeEach, describe, expect, it } from 'vitest';
import { openDb, closeDb } from './db.ts';
import * as garden from './garden.ts';

const writer = garden.writerCtx();
beforeEach(() => { closeDb(); openDb(':memory:'); });

function setup() {
  const sec = garden.createSection({ parentId: null, title: 'Philosophy' }, writer);
  const entry = garden.createEntry({ sectionId: sec.id, title: 'Clare', bodyMd: 'word '.repeat(100).trim(), era: { start: 1945, label: 'English pastoral poetry' } }, writer);
  return { sec, entry };
}

describe('the textbook store', () => {
  it('stores an era and reads it back', () => {
    const { entry } = setup();
    expect(entry.eraStart).toBe(1945);
    expect(entry.eraEnd).toBe(1945);
    expect(entry.eraLabel).toBe('English pastoral poetry');
    expect(entry.timeless).toBe(false);
  });

  it('refuses an edit that shrinks an entry by more than 40% unless allowed', () => {
    const { entry } = setup();
    expect(() => garden.updateEntry(entry.id, { bodyMd: 'short' }, { actor: 'claude', turnId: 't' })).toThrow(/dropping material/);
    expect(garden.getEntry(entry.id)!.bodyMd.length).toBeGreaterThan(100);
  });

  it('allows a shrink when it is explicitly allowed (a condensing pass, or the writer themselves)', () => {
    const { entry } = setup();
    expect(garden.updateEntry(entry.id, { bodyMd: 'short', allowShrink: true }, writer).bodyMd).toBe('short');
  });

  it('undoes a whole turn: what it created is archived, what it edited goes back — including the era', () => {
    const { sec, entry } = setup();
    const turn = garden.createTurn({ kind: 'paste', sourceLabel: 'x' });
    const ctx = { actor: 'claude' as const, turnId: turn.id };
    const made = garden.createEntry({ sectionId: sec.id, title: 'New', bodyMd: 'text here for the new entry' }, ctx);
    garden.updateEntry(entry.id, { era: { start: 1950, label: 'later' } }, ctx);
    expect(garden.getEntry(entry.id)!.eraStart).toBe(1950);
    garden.undoTurn(turn.id);
    expect(garden.getEntry(made.id)!.archivedAt).not.toBeNull();
    expect(garden.getEntry(entry.id)!.eraStart).toBe(1945);
    expect(garden.getEntry(entry.id)!.eraLabel).toBe('English pastoral poetry');
  });

  it('refuses an undo when something later touched the same entry', () => {
    const { entry } = setup();
    const turn = garden.createTurn({ kind: 'paste' });
    garden.updateEntry(entry.id, { era: { start: 1950 } }, { actor: 'claude', turnId: turn.id });
    garden.updateEntry(entry.id, { title: 'Renamed by the writer' }, writer);
    expect(() => garden.undoTurn(turn.id)).toThrow(/Something changed afterwards/);
  });

  it('archives a section with its entries and restores them — nothing is deleted', () => {
    const { sec, entry } = setup();
    garden.archiveSection(sec.id, writer);
    expect(garden.getEntry(entry.id)!.archivedAt).not.toBeNull();
    garden.restoreSection(sec.id, writer);
    expect(garden.getEntry(entry.id)!.archivedAt).toBeNull();
  });

  it('counts words against the budget and prints it in the contents the librarian sees', () => {
    setup();
    expect(garden.totalWords()).toBe(100);
    expect(garden.contentsText()).toContain('100w');
    expect(garden.contentsText()).toContain('Textbook size: 100 of 120,000 words');
  });

  it('merges references as given, without duplicating', () => {
    const { entry } = setup();
    const a = garden.updateEntry(entry.id, { addReferences: [{ author: 'Clare', title: 'The Village Minstrel', year: '1821' }] }, writer);
    const b = garden.updateEntry(entry.id, { addReferences: [{ author: 'clare', title: 'the village minstrel' }] }, writer);
    expect(a.references).toHaveLength(1);
    expect(b.references).toHaveLength(1);
  });

  it('resolves a short id prefix', () => {
    const { sec } = setup();
    expect(garden.resolveSection(sec.id.slice(0, 8)).id).toBe(sec.id);
    expect(() => garden.resolveSection('nope')).toThrow(garden.GardenError);
  });

  it('will not put a section under itself', () => {
    const a = garden.createSection({ parentId: null, title: 'A' }, writer);
    const b = garden.createSection({ parentId: a.id, title: 'B' }, writer);
    expect(() => garden.moveSection(a.id, b.id, undefined, writer)).toThrow(/underneath itself/);
  });
});
