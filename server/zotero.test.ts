import { beforeEach, describe, expect, it } from 'vitest';
import { openDb, closeDb, getDb } from './db.ts';
import * as garden from './garden.ts';

const writer = garden.writerCtx();
beforeEach(() => { closeDb(); openDb(':memory:'); });

function addLibrary() {
  getDb().prepare("INSERT INTO source_item (id, zotero_key, citekey, item_type, title, creators_summary, year, updated_at) VALUES ('1','K1','thoreau2007','book','The Maine Woods: Ktaadn, Chesuncook and the Allegash','Thoreau','2007','')").run();
}
function entryWithRefs() {
  const s = garden.createSection({ parentId: null, title: 'Physics' }, writer);
  return garden.createEntry({ sectionId: s.id, title: 'Wild apples', bodyMd: 'Text.', references: [
    { author: 'Henry Thoreau', title: 'The Maine Woods', year: '2007' },
    { author: 'Donna Whitman', title: 'The Invented Cyborg Dialogues', year: '1999' },
  ] }, writer);
}

describe('reference verification against the Zotero mirror', () => {
  it('flags nothing as verified when no library is loaded, and says so', () => {
    const e = entryWithRefs();
    expect(e.references.every((r) => !r.citekey)).toBe(true);
    expect(garden.getTextbook(0).zoteroLoaded).toBe(false);
  });
  it('matches a real reference and leaves an invented one unverified', () => {
    addLibrary();
    const e = entryWithRefs();
    expect(e.references[0]!.citekey).toBe('thoreau2007');
    expect(e.references[1]!.citekey).toBeNull();
    expect(garden.getTextbook(0).zoteroLoaded).toBe(true);
  });
  it('re-checks existing entries after a sync, without logging a change or touching the text', () => {
    const e = entryWithRefs();
    expect(e.references[0]!.citekey).toBeNull();
    addLibrary();
    const r = garden.reverifyReferences();
    expect(r).toEqual({ checked: 2, verified: 1 });
    const after = garden.getEntry(e.id)!;
    expect(after.references[0]!.citekey).toBe('thoreau2007');
    expect(after.bodyMd).toBe('Text.');
    expect(garden.listChanges('none')).toHaveLength(0);
  });
});
