import { beforeEach, describe, expect, it } from 'vitest';
import { openDb, closeDb } from '../db.ts';
import * as sources from '../sources.ts';
import * as imports from '../imports.ts';
import { ingestFile, planBatches, buildPlan, FOUND_BATCH_CHARS } from './importRunner.ts';

beforeEach(() => { closeDb(); openDb(':memory:'); });

const buf = (s: string) => Buffer.from(s, 'utf8');
const item = (id: string, kind: 'found' | 'mine' | 'quotes', folder: string, length: number) => ({ id, kind, folder, title: id, length });

describe('ingesting one uploaded file', () => {
  it('cleans an Obsidian note, takes its date from frontmatter, and keeps it', async () => {
    const job = imports.createJob('t');
    const r = await ingestFile(job, { path: 'v/Tags/a.md', folder: 'Tags', kind: 'found', lastModified: Date.UTC(2020, 0, 1), buffer: buf('---\ncreated: 2022-03-04\n---\nSee [[Darwin]] on selection, and why it matters for how we think about change over long spans of time.') });
    expect(r.status).toBe('added');
    const s = sources.listByImport(job)[0]!;
    expect(sources.getSourceText(s.id)).toContain('See Darwin on selection');
    expect(sources.getSource(s.id)!.writtenOn).toBe('2022-03-04');
  });
  it('falls back to the file modified date, and skips stubs', async () => {
    const job = imports.createJob('t');
    expect((await ingestFile(job, { path: 'v/a.md', folder: '', kind: 'found', lastModified: Date.UTC(2021, 5, 6), buffer: buf('x'.repeat(200)) })).status).toBe('added');
    expect(sources.getSource(sources.listByImport(job)[0]!.id)!.writtenOn).toBe('2021-06-06');
    expect((await ingestFile(job, { path: 'v/b.md', folder: '', kind: 'found', lastModified: 0, buffer: buf('tiny') })).status).toBe('skipped');
  });
  it('importing the same file twice does nothing the second time', async () => {
    const job = imports.createJob('t');
    const f = { path: 'v/a.md', folder: 'F', kind: 'found' as const, lastModified: 0, buffer: buf('y'.repeat(200)) };
    expect((await ingestFile(job, f)).status).toBe('added');
    expect((await ingestFile(job, f)).status).toBe('duplicate');
  });
  it('keeps a quotes file verbatim — no cleaning at all', async () => {
    const job = imports.createJob('t');
    const raw = '## Metadata\n- Author: [[A B]]\n\n## Highlights\nSee [[this]] exactly.';
    await ingestFile(job, { path: 'v/Readwise/a.md', folder: 'Readwise', kind: 'quotes', lastModified: 0, buffer: buf(raw) });
    expect(sources.getSourceText(sources.listByImport(job)[0]!.id)).toBe(raw);
  });
  it('refuses a file type it cannot read, with a reason', async () => {
    const job = imports.createJob('t');
    const r = await ingestFile(job, { path: 'v/a.doc', folder: '', kind: 'found', lastModified: 0, buffer: buf('x') });
    expect(r.status).toBe('skipped');
    expect(r.reason).toMatch(/\.doc/);
  });
});

describe('planning batches', () => {
  it('groups found notes up to the batch size, in folder order', () => {
    const items = [item('a', 'found', 'F1', 20_000), item('b', 'found', 'F1', 20_000), item('c', 'found', 'F1', 10_000)];
    const plan = planBatches(items, () => '');
    expect(plan.map((p) => p.sourceIds)).toEqual([['a'], ['b', 'c']]);
    expect(plan.every((p) => p.kind === 'found')).toBe(true);
  });
  it('starts a new batch at a folder boundary once the current one is reasonably full', () => {
    const plan = planBatches([item('a', 'found', 'F1', 16_000), item('b', 'found', 'F2', 5_000)], () => '');
    expect(plan).toHaveLength(2);
  });
  it('splits a very long note into slices that together cover all of it', () => {
    const text = Array.from({ length: 400 }, (_, i) => `Paragraph ${i} ${'word '.repeat(40)}`).join('\n\n');
    const plan = planBatches([item('big', 'found', 'F', text.length)], () => text);
    const refs = plan.flatMap((p) => p.sourceIds);
    expect(refs.length).toBeGreaterThan(1);
    let at = 0;
    for (const r of refs) { const [id, range] = r.split('@'); expect(id).toBe('big'); const [from, to] = range!.split('-').map(Number); expect(from).toBe(at); expect(to!).toBeGreaterThan(from!); at = to!; expect(to! - from!).toBeLessThanOrEqual(FOUND_BATCH_CHARS + 8_000); }
    expect(at).toBe(text.length);
  });
  it('puts found first, then mine one by one, then quotes', () => {
    const plan = planBatches([item('q', 'quotes', 'R', 100), item('m', 'mine', 'M', 100), item('f', 'found', 'F', 100)], () => '');
    expect(plan.map((p) => p.kind)).toEqual(['found', 'mine', 'quotes']);
  });
  it('writes the plan to the job, replacing only unstarted batches', async () => {
    const job = imports.createJob('t');
    await ingestFile(job, { path: 'v/F/a.md', folder: 'F', kind: 'found', lastModified: 0, buffer: buf('z'.repeat(200)) });
    expect(buildPlan(job)).toBe(1);
    expect(buildPlan(job)).toBe(1);
    expect(imports.getJob(job)!.batches).toHaveLength(1);
  });
});
