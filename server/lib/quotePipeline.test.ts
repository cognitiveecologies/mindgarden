import { beforeEach, describe, expect, it } from 'vitest';
import { openDb, closeDb } from '../db.ts';
import * as garden from '../garden.ts';
import * as sources from '../sources.ts';
import * as quotes from '../quotes.ts';
import * as store from '../quoteStore.ts';
import * as imports from '../imports.ts';
import * as margins from '../margins.ts';
import { parseReadwise } from './readwise.ts';
import { planNext, placeNotes, forcePipeline, groupForDistilling, OWN_PASS_MIN, SHARED_PASS_HIGHLIGHTS, SHARED_PASS_BOOKS, setLight } from './quotePipeline.ts';
import { fileBook, fileBooks, type JobDeps } from './gardenJobs.ts';
import { buildBookPrompt, buildBooksPrompt } from '../agents/librarian.ts';
import { whenIdle } from './jobQueue.ts';
import type { AiClient } from '../agents/oneshot.ts';

beforeEach(() => { closeDb(); openDb(':memory:'); });

const FILE = `# The Salt Orchard

## Metadata
- Author: [[Wren Calloway]]
- Full Title: The Salt Orchard
- Category: #books

## Highlights
The orchard stood in seawater twice a day. Nobody in the village thought this was strange. Salt.
    - Tags: [[orange]]


    - Note: The tide is the only clock in this book


Each gate along the shore had been painted a different green.
`;

function importFile() {
  const src = sources.createSource({ kind: 'quotes', title: 'Salt Orchard', textMd: FILE, origin: 'vault' }).source;
  const book = parseReadwise(sources.getSourceText(src.id)!);
  const r = quotes.addQuotes(book.quotes.map((q) => ({ ...q, sourceId: src.id })));
  return { src, r };
}

describe('importing highlights with notes', () => {
  it('stores the note, colour and work on the quote, and the note points at their exact words in the source', () => {
    const { src, r } = importFile();
    const q = quotes.getQuote(r.ids[0]!)!;
    expect(q).toMatchObject({ noteText: 'The tide is the only clock in this book', color: 'orange', work: 'The Salt Orchard' });
    expect(q.workId).toBeTruthy();
    const [n] = store.unplacedNotes();
    expect(sources.getSourceText(src.id)!.slice(n!.start, n!.end)).toBe(n!.text);
    expect(quotes.listQuotes({ q: 'only clock in this book' }).total).toBe(1); // the note is searchable
    expect(quotes.listQuotes({ hasNote: true }).total).toBe(1);
    expect(quotes.listQuotes({ color: 'orange' }).total).toBe(1);
  });
  it('re-uploading adds only new highlights, and a note added since is picked up by the highlight already there', () => {
    const first = sources.createSource({ kind: 'quotes', title: 'A', textMd: FILE.replace(/\n    - Note:.*\n/, '\n'), origin: 'vault' }).source;
    const a = quotes.addQuotes(parseReadwise(sources.getSourceText(first.id)!).quotes.map((q) => ({ ...q, sourceId: first.id })));
    expect(a.added).toBe(2);
    expect(quotes.getQuote(a.ids[0]!)!.noteText).toBeNull();
    const { src, r } = importFile(); // same highlights, now with the note
    expect(r).toMatchObject({ added: 0, duplicates: 2 });
    expect(quotes.getQuote(a.ids[0]!)!.noteText).toMatch(/only clock in this book/);
    expect(store.unplacedNotes()[0]!.sourceId).toBe(src.id);
  });
});

describe('placing their notes in the margin', () => {
  it('places the note by pointing at its characters in the source, with the highlight as context, once', async () => {
    importFile();
    const sec = garden.createSection({ parentId: null, title: 'Writing' }, garden.writerCtx());
    const entry = garden.createEntry({ sectionId: sec.id, title: 'Atmosphere in fantasy', bodyMd: 'Setting that feels alive.' }, garden.writerCtx());
    let prompt = '';
    const ai: AiClient = { text: async () => '', json: async (p, schema) => { prompt = p; return schema.parse({ placements: [{ unit: 'u1', kind: 'entry', entry: 'e1', gist: 'The tide is the clock' }] }); } };
    const embed = { passages: async (t: string[]) => t.map(() => new Float32Array(384).fill(0.05)), query: async () => new Float32Array(384) };
    await placeNotes({ ai, place: { embed } }, () => {});
    expect(prompt).toMatch(/the writer's own note, written under a highlight/);
    expect(prompt).toMatch(/stood in seawater/); // the highlight it was written under
    const notes = margins.listMargins();
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatchObject({ entryId: entry.id, text: 'The tide is the only clock in this book' });
    expect(store.unplacedNotes()).toHaveLength(0);
    await placeNotes({ ai, place: { embed } }, () => {}); // nothing left to do
    expect(margins.listMargins()).toHaveLength(1);
  });
});

describe('distilling a book into the textbook', () => {
  function nonfiction() {
    const { ids } = quotes.addQuotes([
      { text: 'Variation is the material on which natural selection works.', author: 'Charles Darwin', work: 'On the Origin of Species', locator: null },
      { text: 'All living forms are related to one another through descent.', author: 'Charles Darwin', work: 'On the Origin of Species', locator: null, note: { text: 'link to ferns?', start: 0, end: 5 } },
    ]);
    const id = store.listWorks()[0]!.id;
    store.setWorkKind(id, 'nonfiction', 'claude', { genre: 'nature writing', year: '2013' });
    return { ids, work: store.getWork(id)! };
  }
  const embed = { passages: async (t: string[]) => t.map(() => new Float32Array(384)), query: async () => new Float32Array(384) };

  it('shows the librarian the highlights numbered and verbatim, marks their note as theirs, and maps numbers back to quote ids', () => {
    const { ids, work } = nonfiction();
    const { prompt, evidence } = buildBookPrompt(work, store.undistilledIdeas(work.id));
    expect(prompt).toMatch(/h1: Variation is the material/);
    expect(prompt).toMatch(/The writer's own note under h2 — theirs, not the author's: link to ferns\?/);
    expect(prompt).toMatch(/nonfiction: “On the Origin of Species” by Charles Darwin \(2013\), nature writing/);
    expect([...evidence.values()].sort()).toEqual([...ids].sort());
  });

  it('runs one turn per chunk, marks highlights distilled only when the turn finishes, and undo frees them', async () => {
    const { ids, work } = nonfiction();
    const seen: { evidence: Map<string, string> | undefined }[] = [];
    let fail = false;
    const deps: JobDeps = {
      embed,
      run: async function* (ctx, _prompt, _c, evidence) {
        seen.push({ evidence });
        const sec = garden.listSections()[0] ?? garden.createSection({ parentId: null, title: 'Ecology' }, ctx);
        const e = garden.createEntry({ sectionId: sec.id, title: `Reciprocity${seen.length}`, bodyMd: 'Darwin argues that taking should be answered with giving.' }, ctx);
        store.linkQuoteToEntry(ids[0]!, e.id, ctx.turnId); // what the librarian's `highlights` argument does
        yield { type: 'result', resultSubtype: fail ? 'error_max_turns' : 'success', credential: 'subscription' };
      },
    };
    fail = true;
    const bad = fileBook({ workId: work.id }, deps); await bad.done;
    expect(store.undistilledIdeas(work.id)).toHaveLength(2); // a failed turn distils nothing
    fail = false;
    const good = fileBook({ workId: work.id }, deps); const [turn] = await good.done;
    await whenIdle();
    expect(turn!.status).toBe('done');
    expect(seen.at(-1)!.evidence!.size).toBe(2);
    expect(store.undistilledIdeas(work.id)).toHaveLength(0);
    expect(store.listWorks()[0]!.entries.map((e) => e.title)).toContain('Reciprocity2');
    const live = garden.listEntries().find((e) => e.title === 'Reciprocity2')!;
    expect(store.quotesOfEntry(live.id).map((q) => q.id)).toEqual([ids[0]]);
    // undoing the turn archives the evidence links and makes the highlights distillable again
    garden.undoTurn(turn!.id);
    store.archiveLinksOfTurn(turn!.id);
    expect(store.quotesOfEntry(live.id)).toHaveLength(0);
    expect(store.undistilledIdeas(work.id)).toHaveLength(2);
  });

  it('only works that feed the textbook with undistilled idea highlights are queued', () => {
    const { work } = nonfiction();
    expect(store.worksToDistil().map((w) => w.work.id)).toEqual([work.id]);
    store.setWorkKind(work.id, 'fiction', 'writer');
    expect(store.worksToDistil()).toEqual([]);
  });
});

describe('the stages of an import', () => {
  it('plans reading first, then distilling/notes/authors/strands, and is finished after that', () => {
    importFile();
    const job = imports.createJob('t');
    imports.addBatch(job, { ord: 0, kind: 'quotes', label: 'parse', sourceIds: [] });
    expect(planNext(job)).toBe(true); // stage A
    const stepsA = imports.getJob(job)!.batches.filter((b) => b.step).map((b) => b.step);
    expect(stepsA).toEqual(['works', 'read', 'embed']);
    store.setWorkKind(store.listWorks()[0]!.id, 'fiction', 'claude');
    expect(planNext(job)).toBe(true); // stage B: a note to place; one craft-less author → no author step; too few quotes for strands
    expect(imports.getJob(job)!.batches.filter((b) => b.step).map((b) => b.step)).toEqual(['works', 'read', 'embed', 'notes']);
    expect(planNext(job)).toBe(false);
  });
  it('does nothing for a job that has no highlights in it', () => {
    importFile();
    const job = imports.createJob('only notes');
    imports.addBatch(job, { ord: 0, kind: 'found', label: 'x', sourceIds: [] });
    expect(planNext(job)).toBe(false);
    forcePipeline(job);
    expect(planNext(job)).toBe(true);
  });
});

describe('sharing a librarian pass between short books', () => {
  const w = (author: string, title: string, waiting: number) => ({ work: { author, title }, waiting });
  it('gives a long book its own pass and pools the short ones, in author order, up to a size', () => {
    const groups = groupForDistilling([w('Zed', 'Big', OWN_PASS_MIN + 20), w('B', 'b2', 20), w('A', 'a1', 20), w('C', 'c1', 20), w('D', 'd1', 20), w('E', 'e1', 10), w('F', 'f1', 3)]);
    expect(groups[0]!.map((x) => x.work.title)).toEqual(['Big']);
    const shared = groups.slice(1);
    expect(shared.flat().map((x) => x.work.title)).toEqual(['a1', 'b2', 'c1', 'd1', 'e1', 'f1']); // author order, none lost
    expect(shared.every((g) => g.reduce((n, x) => n + x.waiting, 0) <= SHARED_PASS_HIGHLIGHTS + OWN_PASS_MIN)).toBe(true);
  });
  it('never puts more than the book limit in one pass', () => {
    const many = Array.from({ length: 2 * SHARED_PASS_BOOKS + 5 }, (_, i) => w('A', `t${String(i).padStart(2, '0')}`, 1));
    expect(groupForDistilling(many).map((g) => g.length)).toEqual([SHARED_PASS_BOOKS, SHARED_PASS_BOOKS, 5]);
  });
  it('reference works ("other") feed the textbook too; fiction does not', () => {
    quotes.addQuotes([
      { text: 'A reference work states that attention can be divided across several tasks only up to a limit.', author: 'Editors', work: 'Oxford Companion', locator: null },
      { text: 'They walked into the house and the house, in its turn, walked into them.', author: 'Novelist', work: 'A Novel', locator: null },
    ]);
    for (const w2 of store.listWorks()) store.setWorkKind(w2.id, w2.title === 'A Novel' ? 'fiction' : 'other', 'claude');
    store.listWorks().forEach((x) => quotes.listQuotes({ workId: x.id }).quotes.forEach((q) => store.applyReading(q.id, { role: 'idea', techniques: [], concepts: [], gloss: null })));
    expect(store.worksToDistil().map((x) => x.work.title)).toEqual(['Oxford Companion']);
  });
  it('one pass over several books heads each with its own author, numbers highlights straight through, and maps every number to one quote', () => {
    const { ids } = quotes.addQuotes([
      { text: 'First author says the self is a process.', author: 'Iris Vale', work: 'Ferries', locator: null },
      { text: 'Second author says the ice remembers.', author: 'Jory Penn', work: 'Lamps', locator: null },
      { text: 'Second author again on the long dark.', author: 'Jory Penn', work: 'Lamps', locator: null },
    ]);
    const ws = store.listWorks();
    const items = ws.map((x) => ({ work: { ...x, kind: 'nonfiction' as const }, quotes: store.undistilledIdeas(x.id).length ? store.undistilledIdeas(x.id) : quotes.listQuotes({ workId: x.id }).quotes.map((q) => ({ id: q.id, text: q.text, note: null })) }));
    const { prompt, evidence } = buildBooksPrompt(items);
    expect(prompt).toMatch(/3 different works|2 different works/);
    expect(prompt).toMatch(/--- WORK 1 of 2: nonfiction .*Iris Vale/);
    expect(prompt).toMatch(/--- WORK 2 of 2: nonfiction .*Jory Penn/);
    expect(prompt).toMatch(/h3: /);
    expect([...evidence.values()].sort()).toEqual([...ids].sort());
    expect(prompt).toMatch(/never blend authors/);
  });
  it('a shared pass is ONE turn, links go to the right entries, and undo frees every highlight it consumed', async () => {
    const { ids } = quotes.addQuotes([
      { text: 'Vale says a ferry timetable is a promise made to the weather.', author: 'Iris Vale', work: 'Ferries', locator: null },
      { text: 'Penn says a lighthouse is mostly a record of nothing happening.', author: 'Jory Penn', work: 'Lamps', locator: null },
    ]);
    for (const x of store.listWorks()) { store.setWorkKind(x.id, 'nonfiction', 'claude'); quotes.listQuotes({ workId: x.id }).quotes.forEach((q) => store.applyReading(q.id, { role: 'idea', techniques: [], concepts: [], gloss: null })); }
    let prompts = 0; let seenEvidence = 0;
    const deps: JobDeps = {
      embed: { passages: async (t: string[]) => t.map(() => new Float32Array(384)), query: async () => new Float32Array(384) },
      run: async function* (ctx, _p, _c, evidence) {
        prompts += 1; seenEvidence = evidence?.size ?? 0;
        const sec = garden.createSection({ parentId: null, title: 'Mind' }, ctx);
        const e = garden.createEntry({ sectionId: sec.id, title: 'Vale on ferries', bodyMd: 'Vale argues a timetable is a promise.' }, ctx);
        store.linkQuoteToEntry(evidence!.get('h1')!, e.id, ctx.turnId);
        yield { type: 'result', resultSubtype: 'success', credential: 'subscription' };
      },
    };
    const { turns, done } = fileBooks({ workIds: store.listWorks().map((x) => x.id) }, deps);
    const [t] = await done; await whenIdle();
    expect(turns).toHaveLength(1); expect(prompts).toBe(1); expect(seenEvidence).toBe(2);
    expect(t!.sourceLabel).toMatch(/2 books/);
    expect(store.undistilledIdeas(store.listWorks()[0]!.id)).toHaveLength(0);
    garden.undoTurn(t!.id); store.archiveLinksOfTurn(t!.id);
    for (const x of store.listWorks()) expect(store.undistilledIdeas(x.id)).toHaveLength(1);
    expect(ids).toHaveLength(2);
  });
});

describe('a light (chunked) import', () => {
  it('leaves strands and author notes for the end; a normal one plans them', () => {
    const many = quotes.addQuotes(Array.from({ length: 70 }, (_, i) => ({ text: `highlight number ${i} that is long enough to count`, author: 'Wren Calloway', work: 'W', locator: null })));
    store.setWorkKind(store.listWorks()[0]!.id, 'fiction', 'claude');
    many.ids.forEach((id) => store.applyReading(id, { role: 'craft', techniques: ['voice & tone'], concepts: [], gloss: 'x' }));
    many.ids.forEach((id, i) => quotes.setQuoteEmbedding(id, new Float32Array(384).fill(i / 100)));
    const steps = (light: boolean) => { const job = imports.createJob('t'); imports.addBatch(job, { ord: 0, kind: 'quotes', label: 'p', sourceIds: [] }); if (light) setLight(job); planNext(job); planNext(job); return imports.getJob(job)!.batches.map((b) => b.step).filter(Boolean); };
    expect(steps(true)).not.toContain('strands');
    expect(steps(true)).not.toContain('authors');
    expect(steps(false)).toEqual(expect.arrayContaining(['authors', 'strands']));
  });
});
