import { beforeEach, describe, expect, it } from 'vitest';
import { openDb, closeDb } from '../db.ts';
import * as quotes from '../quotes.ts';
import * as store from '../quoteStore.ts';
import { cluster, kmeans, rng, strandCount, clusterCount, spansBooks, buildStrands } from './strands.ts';
import { writeAuthorNotes, validNote } from './authorNotes.ts';
import type { AiClient } from '../agents/oneshot.ts';

beforeEach(() => { closeDb(); openDb(':memory:'); });

/** Unit vectors around three well-separated directions in 8 dimensions. */
function blobs(perBlob: number): Float32Array[] {
  const rand = rng(99);
  const out: Float32Array[] = [];
  for (const axis of [0, 3, 6]) for (let i = 0; i < perBlob; i += 1) {
    const v = new Float32Array(8).map(() => (rand() - 0.5) * 0.15); v[axis] = 1;
    const n = Math.sqrt(v.reduce((s, x) => s + x * x, 0)); out.push(v.map((x) => x / n) as Float32Array);
  }
  return out;
}

describe('strands', () => {
  it('k-means is deterministic for a seed and separates obvious groups', () => {
    const v = blobs(12);
    const a = kmeans(v, 3, 7).assign; const b = kmeans(v, 3, 7).assign;
    expect(a).toEqual(b);
    for (let blob = 0; blob < 3; blob += 1) expect(new Set(a.slice(blob * 12, blob * 12 + 12)).size).toBe(1);
    expect(new Set(a).size).toBe(3);
  });
  it('every quote lands in exactly one strand, best-first, and tiny clusters are dropped', () => {
    const v = blobs(12);
    const ids = v.map((_, i) => `q${i}`);
    const cs = cluster(ids, v, 3);
    expect(cs).toHaveLength(3);
    expect(cs.flatMap((c) => c.quoteIds).sort()).toEqual([...ids].sort());
    expect(cs[0]!.central.length).toBe(12);
    const tiny = cluster(['a', 'b', 'c'], blobs(1), 3);
    expect(tiny).toEqual([]); // < 5 members each
  });
  it('picks a sensible number of strands, grouping more finely than it shows', () => {
    expect(strandCount(100)).toBe(12); expect(strandCount(4759)).toBe(30); expect(strandCount(1000)).toBe(22);
    expect(clusterCount(100)).toBe(24); expect(clusterCount(1000)).toBe(45); expect(clusterCount(4759)).toBe(80);
  });
  it('keeps only groups that run across several books — one book’s storyline is not a strand', () => {
    expect(spansBooks(['a', 'a', 'a', 'a', 'a', 'a'])).toBe(false); // one book
    expect(spansBooks(['a', 'a', 'a', 'a', 'b', 'c'])).toBe(false); // one book supplies two thirds
    expect(spansBooks(['a', 'a', 'b', 'b', 'c', 'c'])).toBe(true);
    expect(spansBooks(['a', 'b'])).toBe(false); // fewer than three books
    expect(spansBooks([undefined, undefined])).toBe(true); // no book information
    const v = blobs(12); const ids = v.map((_, i) => `q${i}`);
    const oneBook = new Map(ids.map((id) => [id, 'W']));
    expect(cluster(ids, v, 3, 7, oneBook)).toEqual([]);
    const mixed = new Map(ids.map((id, i) => [id, `W${i % 4}`]));
    expect(cluster(ids, v, 3, 7, mixed)).toHaveLength(3);
  });
  it('names strands through the AI client but membership comes from code (only multi-book groups), and an invented id is ignored', async () => {
    const vs = blobs(60);
    quotes.addQuotes(vs.map((_, i) => ({ text: `passage number ${i} about something`, author: 'A', work: `Book ${i % 5}`, locator: null })));
    const all = quotes.listQuotes({ limit: 1000 }).quotes;
    all.forEach((q, i) => quotes.setQuoteEmbedding(q.id, vs[i]!));
    const ai: AiClient = { text: async () => '', json: async (_p, schema) => schema.parse({ strands: [{ id: 's1', title: 'First', description: 'd' }, { id: 's9', title: 'Invented' }] }) };
    const r = await buildStrands({ ai });
    expect(r.quotes).toBe(180);
    const ss = store.listStrands(3);
    expect(ss.length).toBeGreaterThan(0);
    const members = ss.reduce((n, s) => n + s.size, 0);
    expect(members).toBeGreaterThanOrEqual(10);
    expect(members).toBeLessThanOrEqual(180);
    expect(ss.some((s) => s.title === 'Invented')).toBe(false);
    expect(ss.some((s) => s.title === 'First')).toBe(true);
  });
  it('a storyline confined to one book makes no strand at all', async () => {
    const vs = blobs(60);
    quotes.addQuotes(vs.map((_, i) => ({ text: `scene ${i} with the same characters`, author: 'A', work: 'Only Book', locator: null })));
    quotes.listQuotes({ limit: 1000 }).quotes.forEach((q, i) => quotes.setQuoteEmbedding(q.id, vs[i]!));
    const ai: AiClient = { text: async () => '', json: async (_p, schema) => schema.parse({ strands: [] }) };
    await buildStrands({ ai });
    expect(store.listStrands()).toEqual([]);
  });
  it('a rebuild keeps the previous strands but only the new ones are shown', () => {
    quotes.addQuotes([{ text: 'a quotation that is long enough', author: 'A', work: 'W', locator: null }]);
    const id = quotes.listQuotes().quotes[0]!.id;
    store.saveStrands([{ title: 'Old', description: '', quoteIds: [id] }]);
    store.saveStrands([{ title: 'New', description: '', quoteIds: [id] }]);
    expect(store.listStrands().map((s) => s.title)).toEqual(['New']);
  });
});

describe('author notes', () => {
  function craft(author: string, n: number) {
    const { ids } = quotes.addQuotes(Array.from({ length: n }, (_, i) => ({ text: `${author} passage ${i} that is long enough to be kept`, author, work: `${author} book`, locator: null })));
    ids.forEach((id) => store.setRoleByWriter(id, 'craft'));
  }
  it('writes a note only for authors with enough craft highlights, and only valid notes are kept', async () => {
    craft('Wren Calloway', 6); craft('Few Highlights', 2);
    const ai: AiClient = { text: async () => '', json: async (_p, schema) => schema.parse({ note: 'Many of these passages describe weather at length and then stop short, usually on the name of an ordinary object.' }) };
    expect(await writeAuthorNotes({ ai })).toMatchObject({ written: 1 });
    expect(store.currentAuthorNote('Wren Calloway')!.quoteCount).toBe(6);
    expect(store.currentAuthorNote('Few Highlights')).toBeNull();
    expect(validNote('too short')).toBeNull();
  });
  it('does not rewrite a note until the author has many more highlights, and keeps the old version', async () => {
    craft('Nora Quill', 6);
    let calls = 0;
    const ai: AiClient = { text: async () => '', json: async (_p, schema) => { calls += 1; return schema.parse({ note: `Note version ${calls}: most of these are lists of plain objects, with one colour named near the end of each.` }); } };
    await writeAuthorNotes({ ai }); await writeAuthorNotes({ ai });
    expect(calls).toBe(1);
    craft('Nora Quill', 0);
    const more = quotes.addQuotes(Array.from({ length: 11 }, (_, i) => ({ text: `Nora Quill further passage ${i} long enough`, author: 'Nora Quill', work: 'Nora Quill book', locator: null })));
    more.ids.forEach((id) => store.setRoleByWriter(id, 'craft'));
    await writeAuthorNotes({ ai });
    expect(calls).toBe(2);
    expect(store.currentAuthorNote('Nora Quill')!.noteMd).toMatch(/version 2/);
  });
});
