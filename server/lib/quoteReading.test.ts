import { beforeEach, describe, expect, it } from 'vitest';
import { openDb, closeDb } from '../db.ts';
import * as quotes from '../quotes.ts';
import * as store from '../quoteStore.ts';
import { applyKinds, applyReadAnswer, classifyWorks, readHighlights } from './quoteReading.ts';
import type { AiClient } from '../agents/oneshot.ts';

beforeEach(() => { closeDb(); openDb(':memory:'); });

function seed() {
  const { ids } = quotes.addQuotes([
    { text: 'The forest was a held breath, green on green, and the light came down in coins.', author: 'Wren Calloway', work: 'The Glass Hedge', locator: null },
    { text: 'Attention is the rarest and purest form of generosity, and it is slowly being eroded.', author: 'Ben Arkwright', work: 'The Quiet Desk', locator: null },
  ]);
  const works = store.listWorks();
  return { ids, raven: works.find((w) => w.title === 'The Glass Hedge')!, focus: works.find((w) => w.title === 'The Quiet Desk')! };
}
const fake = (answer: unknown): AiClient => ({ text: async () => '', json: async (_p, schema) => schema.parse(answer) });

describe('classifying works', () => {
  it('records only kinds from the fixed list, ignores unknown ids, and never replaces the writer', () => {
    const { raven, focus } = seed();
    const map = new Map([['w1', raven.id], ['w2', focus.id]]);
    store.setWorkKind(focus.id, 'hybrid', 'writer');
    const r = applyKinds({ works: [{ id: 'w1', kind: 'Fiction', genre: 'YA fantasy', year: '2012' }, { id: 'w2', kind: 'nonfiction' }, { id: 'w9', kind: 'fiction' }, { id: 'w1', kind: 'banana' }] }, map);
    expect(r).toEqual({ set: 1, skipped: 3 });
    const ws = store.listWorks();
    expect(ws.find((w) => w.id === raven.id)).toMatchObject({ kind: 'fiction', kindSource: 'claude', genre: 'YA fantasy', year: '2012' });
    expect(ws.find((w) => w.id === focus.id)).toMatchObject({ kind: 'hybrid', kindSource: 'writer' });
  });
  it('a work kind sets the default role of highlights nobody has decided', () => {
    const { ids, raven } = seed();
    store.setWorkKind(raven.id, 'fiction', 'claude');
    expect(quotes.getQuote(ids[0]!)!.role).toBe('craft');
    expect(quotes.getQuote(ids[0]!)!.roleSource).toBe('default');
  });
  it('classifies every unclassified work through the AI client', async () => {
    seed();
    const ai: AiClient = { text: async () => '', json: async (_p, schema) => schema.parse({ works: [{ id: 'w1', kind: 'fiction' }, { id: 'w2', kind: 'nonfiction' }] }) };
    expect(await classifyWorks({ ai })).toEqual({ set: 2, skipped: 0 });
    expect(store.unclassifiedWorks()).toHaveLength(0);
  });
});

describe('reading each highlight', () => {
  function prepared() {
    const s = seed();
    store.setWorkKind(s.raven.id, 'fiction', 'claude');
    store.setWorkKind(s.focus.id, 'nonfiction', 'claude');
    return s;
  }
  it('keeps a default when the answer follows it, flips it when the line warrants, and attaches techniques/gloss only to craft', async () => {
    const { ids } = prepared();
    const one = { role: 'craft', techniques: ['Imagery & Description', 'made-up technique', 'rhythm & sound', 'voice & tone'], gloss: 'Stacks green on green so the forest is felt as a held breath.', concepts: ['ignored'] };
    // Both books' highlights now go to the AI in ONE call, so the answer covers both (h1 and h2).
    const ai = fake({ highlights: [{ id: 'h1', ...one }, { id: 'h2', ...one }] });
    // First work in order is The Glass Hedge (work id order is insertion), second The Quiet Desk.
    const r = await readHighlights({ limit: 10, ai });
    expect(r.read).toBe(2);
    const raven = quotes.getQuote(ids[0]!)!;
    expect(raven.role).toBe('craft');
    expect(raven.techniques).toEqual(['imagery & description', 'rhythm & sound']); // list only, capped at two
    expect(raven.gloss).toMatch(/held breath/);
    expect(raven.concepts).toEqual([]);
  });
  it('ignores invented ids and duplicate answers; unanswered highlights keep their default and are marked read', () => {
    const { ids } = prepared();
    const shown = new Map([['h1', { id: ids[1]!, defaultRole: 'idea' as const }], ['h2', { id: ids[0]!, defaultRole: 'craft' as const }]]);
    const r = applyReadAnswer({ highlights: [{ id: 'h1', role: 'idea', concepts: ['Attention ', 'attention', 'generosity'] }, { id: 'h1', role: 'craft' }, { id: 'h77', role: 'craft' }] }, shown);
    expect(r).toMatchObject({ read: 1, unanswered: 1, ignored: 2 });
    expect(quotes.getQuote(ids[1]!)).toMatchObject({ role: 'idea', concepts: ['attention', 'generosity'], gloss: null });
    expect(quotes.getQuote(ids[0]!)!.role).toBe('craft'); // default
    expect(store.unreadCount()).toBe(0);
  });
  it('a nonfiction line read as craft flips it, and says so', () => {
    const { ids } = prepared();
    const r = applyReadAnswer({ highlights: [{ id: 'h1', role: 'craft', techniques: ['the line that stands alone'], gloss: 'A single sentence that works as an aphorism.' }] }, new Map([['h1', { id: ids[1]!, defaultRole: 'idea' as const }]]));
    expect(r.flipped).toBe(1);
    expect(quotes.getQuote(ids[1]!)).toMatchObject({ role: 'craft', roleSource: 'claude' });
  });
  it('never overwrites a role the writer set — their setting survives any later reading', () => {
    const { ids } = prepared();
    store.setRoleByWriter(ids[0]!, 'idea');
    applyReadAnswer({ highlights: [{ id: 'h1', role: 'craft', techniques: ['voice & tone'], gloss: 'x' }] }, new Map([['h1', { id: ids[0]!, defaultRole: 'craft' as const }]]));
    expect(quotes.getQuote(ids[0]!)).toMatchObject({ role: 'idea', roleSource: 'writer' });
    store.setWorkKind(store.listWorks()[0]!.id, 'nonfiction', 'claude'); // changing a work's kind does not touch it either
    expect(quotes.getQuote(ids[0]!)!.role).toBe('idea');
  });
  it('packs highlights from several books into ONE call, each tagged with its book and default role', async () => {
    const { raven, focus } = seed();
    store.setWorkKind(raven.id, 'fiction', 'claude'); store.setWorkKind(focus.id, 'nonfiction', 'claude');
    const prompts: string[] = [];
    const ai: AiClient = { text: async () => '', json: async (p, schema) => { prompts.push(p); return schema.parse({ highlights: [] }); } };
    await readHighlights({ limit: 10, ai });
    expect(prompts).toHaveLength(1); // two books, one call
    expect(prompts[0]).toMatch(/W1: “.*” by .* — kind: (fiction|nonfiction)/);
    expect(prompts[0]).toMatch(/W2: “.*” by .* — kind: (fiction|nonfiction)/);
    expect(prompts[0]).toMatch(/h1 \[W\d, default: (craft|idea)\]/);
    expect(store.unreadCount()).toBe(0);
  });
});
