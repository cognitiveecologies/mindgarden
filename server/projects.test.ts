import { beforeEach, describe, expect, it } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { openDb, closeDb, migrate } from './db.ts';
import * as garden from './garden.ts';
import * as sources from './sources.ts';
import * as projects from './projects.ts';
import { inheritFromTurn, backfillSource, applyProjectLinks, rankCandidates, centroid, backReadProject, type ShortItem } from './lib/projectLinker.ts';
import { planBatches } from './lib/importRunner.ts';
import { projectSubtree } from '../shared/projectView.ts';
import type { AiClient } from './agents/oneshot.ts';
import type { EntryEmbedder } from './lib/gardenSearch.ts';

beforeEach(() => { closeDb(); openDb(':memory:'); });

const unit = (...xs: number[]) => { const v = Float32Array.from(xs); const n = Math.hypot(...xs) || 1; return v.map((x) => x / n); };

function textbook() {
  const phil = garden.createSection({ parentId: null, title: 'Philosophy' }, garden.writerCtx());
  const phen = garden.createSection({ parentId: phil.id, title: 'Pastoral poetry' }, garden.writerCtx());
  const bio = garden.createSection({ parentId: null, title: 'Biology' }, garden.writerCtx());
  return { phil, phen, bio };
}

describe('the project store', () => {
  it('never brings back a link the writer dismissed — unless they relink it themselves', () => {
    const p = projects.createProject({ title: 'Survey' });
    expect(projects.link(p.id, 'entry', 'e1', { origin: 'garden', reason: 'x' })).toBe('created');
    const l = projects.linksFor(p.id)[0]!;
    expect(l.status).toBe('suggested');
    projects.dismiss(l.id);
    expect(projects.link(p.id, 'entry', 'e1', { origin: 'garden' })).toBe('unchanged');
    expect(projects.link(p.id, 'entry', 'e1', { origin: 'source' })).toBe('unchanged');
    expect(projects.linksFor(p.id)).toHaveLength(0);
    expect(projects.knownTargets(p.id).has('entry:e1')).toBe(true);
    expect(projects.link(p.id, 'entry', 'e1', { origin: 'writer' })).toBe('upgraded');
    expect(projects.linksFor(p.id)[0]!.status).toBe('confirmed');
  });

  it('never downgrades a confirmed link, and upgrades a suggestion when a tagged source confirms it', () => {
    const p = projects.createProject({ title: 'Survey' });
    projects.link(p.id, 'entry', 'e1', { origin: 'writer' });
    expect(projects.link(p.id, 'entry', 'e1', { origin: 'garden' })).toBe('unchanged');
    expect(projects.linksFor(p.id)[0]!.status).toBe('confirmed');
    projects.link(p.id, 'entry', 'e2', { origin: 'garden' });
    expect(projects.link(p.id, 'entry', 'e2', { origin: 'source', turnId: 't9' })).toBe('upgraded');
    expect(projects.linksFor(p.id).find((l) => l.targetId === 'e2')).toMatchObject({ status: 'confirmed', origin: 'source', turnId: 't9' });
  });

  it('undoing a turn archives only the links that turn made, and they can be made again', () => {
    const p = projects.createProject({ title: 'Survey' });
    projects.link(p.id, 'entry', 'a', { origin: 'garden', turnId: 'T1' });
    projects.link(p.id, 'entry', 'b', { origin: 'garden', turnId: 'T2' });
    expect(projects.undoLinkTurn('T1')).toBe(1);
    expect(projects.linksFor(p.id).map((l) => l.targetId)).toEqual(['b']);
    expect(projects.knownTargets(p.id).has('entry:a')).toBe(false);
    expect(projects.link(p.id, 'entry', 'a', { origin: 'garden', turnId: 'T3' })).toBe('created');
  });

  it('refuses two projects with the same name', () => {
    projects.createProject({ title: 'Survey' });
    expect(() => projects.createProject({ title: 'survey' })).toThrow(projects.ProjectError);
  });
});

describe('inheritance: what is filed from a tagged source joins its projects', () => {
  it('links the entries a paste created and the ones it extended', () => {
    const { phen, bio } = textbook();
    const p = projects.createProject({ title: 'Tide survey' });
    const older = garden.createEntry({ sectionId: bio.id, title: 'Kelp', bodyMd: 'Kelp shelters the pool.' }, garden.writerCtx());
    const untouched = garden.createEntry({ sectionId: bio.id, title: 'Lichen', bodyMd: 'A symbiosis.' }, garden.writerCtx());
    const src = sources.createSource({ kind: 'found', title: 'Shores', textMd: 'about shores', origin: 'paste' }).source;
    projects.tagSource(src.id, p.id, 'for');
    const turn = garden.createTurn({ kind: 'paste', sourceId: src.id, sourceLabel: 'Shores' });
    const ctx = { actor: 'claude' as const, turnId: turn.id };
    const made = garden.createEntry({ sectionId: phen.id, title: 'Pools mapped', bodyMd: 'Tide pools.' }, ctx);
    garden.updateEntry(older.id, { bodyMd: 'Kelp shelters the pool, which keeps it cool.' }, ctx);
    expect(inheritFromTurn(turn.id)).toBe(2);
    const linked = projects.linksFor(p.id).map((l) => l.targetId).sort();
    expect(linked).toEqual([made.id, older.id].sort());
    expect(linked).not.toContain(untouched.id);
    expect(projects.linksFor(p.id).every((l) => l.origin === 'source' && l.status === 'confirmed')).toBe(true);
  });

  it('an untagged paste links nothing', () => {
    const { bio } = textbook();
    projects.createProject({ title: 'Survey' });
    const src = sources.createSource({ kind: 'found', title: 'x', textMd: 'x', origin: 'paste' }).source;
    const turn = garden.createTurn({ kind: 'paste', sourceId: src.id });
    garden.createEntry({ sectionId: bio.id, title: 'A', bodyMd: 'a' }, { actor: 'claude', turnId: turn.id });
    expect(inheritFromTurn(turn.id)).toBe(0);
  });

  it('tagging a source later links what already came from it, as one undoable turn', () => {
    const { bio } = textbook();
    const p = projects.createProject({ title: 'Survey' });
    const src = sources.createSource({ kind: 'found', title: 'Old paste', textMd: 'old', origin: 'paste' }).source;
    const turn = garden.createTurn({ kind: 'paste', sourceId: src.id });
    const e = garden.createEntry({ sectionId: bio.id, title: 'A', bodyMd: 'a' }, { actor: 'claude', turnId: turn.id });
    projects.tagSource(src.id, p.id, 'for');
    const r = backfillSource(src.id, p.id);
    expect(r.linked).toBe(1);
    expect(projects.linksFor(p.id)[0]!.targetId).toBe(e.id);
    projects.undoLinkTurn(r.turn.id);
    expect(projects.linksFor(p.id)).toHaveLength(0);
  });
});

describe('the garden\'s suggestions are taken only by number', () => {
  const shortlist: ShortItem[] = [{ target: 'entry', id: 'A', line: '' }, { target: 'entry', id: 'B', line: '' }, { target: 'quote', id: 'Q', line: '' }];

  it('ignores numbers it never showed and repeats; skips what the writer dismissed; keeps what exists', () => {
    const p = projects.createProject({ title: 'Survey' });
    projects.link(p.id, 'entry', 'B', { origin: 'garden' });
    projects.dismiss(projects.linksFor(p.id)[0]!.id);
    projects.link(p.id, 'quote', 'Q', { origin: 'writer' });
    const made = applyProjectLinks({ links: [{ n: 0 }, { n: 7 }, { n: 1, reason: '  Sets up the question  ', strength: 'core' }, { n: 1 }, { n: 2 }, { n: 3 }] }, shortlist, p.id, 'T');
    expect(made).toBe(1);
    const live = projects.linksFor(p.id);
    expect(live.find((l) => l.targetId === 'A')).toMatchObject({ status: 'suggested', origin: 'garden', reason: 'Sets up the question', strength: 'core', turnId: 'T' });
    expect(live.find((l) => l.targetId === 'Q')!.status).toBe('confirmed');
    expect(live.some((l) => l.targetId === 'B')).toBe(false);
  });
});

describe('ranking what might belong', () => {
  it('the centroid of what is already confirmed reaches an item far from the brief', () => {
    const profile = unit(1, 0, 0);
    const confirmed = [unit(0, 1, 0.1), unit(0, 1, -0.1)];
    const items = [{ key: 'near-brief', vec: unit(0.9, 0.1, 0) }, { key: 'near-confirmed', vec: unit(0, 1, 0) }, { key: 'far', vec: unit(0, 0, 1) }];
    const withoutCentre = rankCandidates(items, profile, null, new Set(), new Set(), 3, 0.3).map((r) => r.key);
    expect(withoutCentre).toEqual(['near-brief']);
    const withCentre = rankCandidates(items, profile, centroid(confirmed), new Set(), new Set(), 3, 0.3).map((r) => r.key);
    expect(withCentre).toContain('near-confirmed');
    expect(withCentre).not.toContain('far');
  });

  it('leaves out what is already linked or dismissed, and gives a small bonus for shared thinkers', () => {
    const profile = unit(1, 0);
    const items = [{ key: 'a', vec: unit(1, 1) }, { key: 'b', vec: unit(1, 1), terms: ['Thoreau'] }, { key: 'c', vec: unit(1, 0) }];
    const r = rankCandidates(items, profile, null, new Set(['thoreau']), new Set(['c']), 5);
    expect(r.map((x) => x.key)).toEqual(['b', 'a']);
  });
});

describe('back-reading the whole garden', () => {
  it('suggests what Claude picks from the closest entries, and never what was dismissed', async () => {
    const { bio, phen } = textbook();
    const a = garden.createEntry({ sectionId: bio.id, title: 'Kelp forests', bodyMd: 'kelp' }, garden.writerCtx());
    const b = garden.createEntry({ sectionId: phen.id, title: 'Embodiment', bodyMd: 'body' }, garden.writerCtx());
    const p = projects.createProject({ title: 'Tide survey', briefMd: 'A survey of tide pools.' });
    projects.link(p.id, 'entry', b.id, { origin: 'garden' });
    projects.dismiss(projects.linksFor(p.id)[0]!.id);
    const embed: EntryEmbedder = { passages: async (t) => t.map(() => unit(1, 0)), query: async () => unit(1, 0) };
    const shown: string[] = [];
    const ai: AiClient = { text: async () => '', json: async (prompt) => { shown.push(prompt); return { links: [{ n: 1, reason: 'Kelp shelters the pools', strength: 'core' }, { n: 2 }] } as never; } };
    const r = await backReadProject(p.id, 'T', { ai, embed });
    expect(r).toEqual({ suggested: 1, considered: 1 });
    expect(shown[0]).toContain('Kelp forests');
    expect(shown[0]).not.toContain('Embodiment');
    expect(projects.linksFor(p.id).map((l) => l.targetId)).toEqual([a.id]);
  });

  it('does not ask about the same items again until the description changes', async () => {
    const { bio } = textbook();
    const a = garden.createEntry({ sectionId: bio.id, title: 'Kelp forests', bodyMd: 'kelp' }, garden.writerCtx());
    const p = projects.createProject({ title: 'Tide survey', briefMd: 'A survey.' });
    const embed: EntryEmbedder = { passages: async (t) => t.map(() => unit(1, 0)), query: async () => unit(1, 0) };
    const asked: string[] = [];
    const ai: AiClient = { text: async () => '', json: async (prompt) => { asked.push(prompt); return { links: [] } as never; } };
    expect(await backReadProject(p.id, 'T1', { ai, embed })).toEqual({ suggested: 0, considered: 1 });
    expect(await backReadProject(p.id, 'T2', { ai, embed })).toEqual({ suggested: 0, considered: 0 });
    projects.updateProject(p.id, { briefMd: 'A survey of tide pools and kelp.' });
    const yes: AiClient = { text: async () => '', json: async () => ({ links: [{ n: 1, reason: 'now it fits' }] }) as never };
    expect(await backReadProject(p.id, 'T3', { ai: yes, embed })).toEqual({ suggested: 1, considered: 1 });
    expect(projects.linksFor(p.id)[0]!.targetId).toBe(a.id);
    expect(asked).toHaveLength(1);
  });
});

describe('import batches keep projects apart', () => {
  it('never mixes sources of different projects in one found batch', () => {
    const item = (id: string, projectKey: string) => ({ id, kind: 'found' as const, folder: 'F', title: id, length: 1000, projectKey });
    const plan = planBatches([item('a', 'p1'), item('b', 'p1'), item('c', ''), item('d', 'p1,p2')], () => '');
    expect(plan.map((p) => p.sourceIds)).toEqual([['a', 'b'], ['c'], ['d']]);
  });
});

describe('a project\'s mini textbook keeps the textbook\'s shape', () => {
  it('keeps the sections holding its entries plus their ancestors, in order', () => {
    const sections = [{ id: 'phil', parentId: null }, { id: 'phen', parentId: 'phil' }, { id: 'ethics', parentId: 'phil' }, { id: 'bio', parentId: null }, { id: 'eco', parentId: 'bio' }];
    expect(projectSubtree(sections, [{ sectionId: 'phen' }, { sectionId: 'eco' }]).map((s) => s.id)).toEqual(['phil', 'phen', 'bio', 'eco']);
    expect(projectSubtree(sections, [])).toEqual([]);
  });
});

describe('migration 003', () => {
  it('keeps every turn already recorded, and allows the new link turns', () => {
    const db = new DatabaseSync(':memory:');
    migrate(db, '002_zotero');
    db.prepare("INSERT INTO turn (id, kind, status, created_at) VALUES ('t1', 'paste', 'done', '2026-01-01')").run();
    db.prepare("INSERT INTO turn (id, kind, status, reply_md, created_at) VALUES ('t2', 'margin', 'done', 'Placed', '2026-01-02')").run();
    expect(() => db.prepare("INSERT INTO turn (id, kind, created_at) VALUES ('x', 'link', '2026')").run()).toThrow();
    migrate(db);
    expect(db.prepare('SELECT id, kind, reply_md FROM turn ORDER BY id').all().map((r) => ({ ...r }))).toEqual([{ id: 't1', kind: 'paste', reply_md: null }, { id: 't2', kind: 'margin', reply_md: 'Placed' }]);
    db.prepare("INSERT INTO turn (id, kind, created_at) VALUES ('t3', 'link', '2026')").run();
    db.close();
  });
});
