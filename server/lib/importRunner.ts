import * as garden from '../garden.ts';
import * as sources from '../sources.ts';
import * as quotes from '../quotes.ts';
import * as imports from '../imports.ts';
import * as projects from '../projects.ts';
import { inheritQuotes, linkFromSource } from './projectLinker.ts';
import { fileSources, startTask, liveDeps, type JobDeps } from './gardenJobs.ts';
import { startPlacement, type PlaceDeps } from './marginPlacer.ts';
import { looksLikeReadwise, parseReadwise } from './readwise.ts';
import { looksLikeAnnotated, parseAnnotated } from './annotatedSource.ts';
import { looksLikeClippings, parseClippings } from './kindleClippings.ts';
import * as quotePipeline from './quotePipeline.ts';
import { parseQuotes } from './quoteParse.ts';
import { featureSections } from './quoteFeature.ts';
import { chunkMarkdown } from './chunking.ts';
import { cleanObsidian, dayOf, MIN_NOTE_CHARS } from './vaultClean.ts';
import { importForGarden, IngestError } from './docIngest.ts';
import { claudeClient, type AiClient } from '../agents/oneshot.ts';
import type { SourceKind } from '../../shared/types.ts';

/**
 * Bulk import. The browser reads a folder and sends its files one at a time
 * (`ingestFile`): each becomes a `source`, kept word for word, deduplicated by
 * content so importing twice does nothing. `planBatches` then groups them, and
 * `run` works through the batches in order — found material first (so there are
 * entries to put margin notes beside), then the writer's own writing, then quotes,
 * then the choice of featured quotes. It can be paused between batches and
 * resumed; a failed batch is noted and the rest carry on.
 */

export const FOUND_BATCH_CHARS = 35_000;
const SLICE_CHARS = 30_000;
const QUOTE_FILES_PER_BATCH = 25;

/* ---------------- one uploaded file ---------------- */

export interface IngestResult { status: 'added' | 'duplicate' | 'skipped'; reason?: string }

export async function ingestFile(importId: string, f: { path: string; folder: string; kind: SourceKind; lastModified: number; buffer: Buffer; projectIds?: string[] }): Promise<IngestResult> {
  const name = f.path.replace(/^.*\//, '');
  const ext = (/\.([^.]+)$/.exec(name)?.[1] ?? '').toLowerCase();
  let title = name.replace(/\.[^.]+$/, '');
  let textMd: string; let writtenOn: string | null = dayOf(f.lastModified);
  try {
    if (ext === 'md' || ext === 'markdown' || ext === 'txt') {
      const raw = f.buffer.toString('utf8');
      if (f.kind === 'quotes') textMd = raw.replace(/\r\n?/g, '\n').trim(); // verbatim: a quote file is never rewritten
      else { const c = cleanObsidian(raw); textMd = c.textMd; writtenOn = c.writtenOn ?? writtenOn; }
    } else {
      const imp = await importForGarden(f.buffer, name);
      textMd = imp.textMd; title = imp.title;
    }
  } catch (e) {
    if (e instanceof IngestError) return { status: 'skipped', reason: e.message };
    throw e;
  }
  if (f.kind !== 'quotes' && textMd.length < MIN_NOTE_CHARS) return { status: 'skipped', reason: 'too short to learn anything from' };
  if (!textMd) return { status: 'skipped', reason: 'empty' };
  const { source, created } = sources.createSource({ kind: f.kind, title, textMd, origin: 'vault', vaultPath: f.path, folder: f.folder || null, writtenOn, importId });
  for (const pid of (f.projectIds ?? []).filter((id) => projects.getProject(id))) {
    projects.tagSource(source.id, pid, 'for');
    // Already in the garden from an earlier import: link what came from it now, since it will not be filed again.
    if (!created) linkFromSource(source.id, pid, null);
  }
  return { status: created ? 'added' : 'duplicate' };
}

/* ---------------- planning ---------------- */

export interface PlannedBatch { kind: SourceKind; label: string; sourceIds: string[] }

/** Cuts a long source into slices at paragraph boundaries, as `id@from-to` references. */
function slicesOf(id: string, text: string): string[] {
  const chunks = chunkMarkdown(text, SLICE_CHARS, SLICE_CHARS + 8_000);
  const out: string[] = [];
  let from = 0;
  for (const c of chunks) { if (c.charEnd - from >= SLICE_CHARS * 0.7) { out.push(`${id}@${from}-${c.charEnd}`); from = c.charEnd; } }
  if (from < text.length) out.push(`${id}@${from}-${text.length}`);
  return out.length ? out : [id];
}

/**
 * `projectKey` (the sorted ids of the projects a source is tagged with) keeps sources of different projects out of
 * one found batch — so everything a batch's turn files can be linked to exactly the projects its sources belong to.
 */
export function planBatches(items: { id: string; kind: SourceKind; folder: string | null; title: string; length: number; projectKey?: string }[], textOf: (id: string) => string): PlannedBatch[] {
  const out: PlannedBatch[] = [];

  // found: neighbours in the same folder travel together, up to ~35k characters.
  const found = items.filter((i) => i.kind === 'found');
  let cur: { ref: string; len: number; folder: string; key: string }[] = []; let curChars = 0;
  const flush = () => {
    if (!cur.length) return;
    const folders = [...new Set(cur.map((c) => c.folder || 'the vault'))];
    out.push({ kind: 'found', label: `${folders.slice(0, 2).join(', ')}${folders.length > 2 ? '…' : ''} (${cur.length} note${cur.length === 1 ? '' : 's'})`, sourceIds: cur.map((c) => c.ref) });
    cur = []; curChars = 0;
  };
  for (const it of found) {
    const refs = it.length > FOUND_BATCH_CHARS + 5_000 ? slicesOf(it.id, textOf(it.id)) : [it.id];
    for (const ref of refs) {
      const len = it.length > FOUND_BATCH_CHARS + 5_000 ? Math.min(it.length, SLICE_CHARS) : it.length;
      const folder = it.folder ?? '';
      const key = it.projectKey ?? '';
      if (cur.length && (curChars + len > FOUND_BATCH_CHARS || key !== cur[cur.length - 1]!.key || (folder !== cur[cur.length - 1]!.folder && curChars >= 15_000))) flush();
      cur.push({ ref, len, folder, key }); curChars += len;
    }
  }
  flush();

  // mine: one source per batch, so each can be placed (and undone) on its own.
  for (const it of items.filter((i) => i.kind === 'mine')) out.push({ kind: 'mine', label: `${it.title}`, sourceIds: [it.id] });

  // quotes: grouped, since parsing a Readwise export costs nothing.
  const q = items.filter((i) => i.kind === 'quotes');
  for (let i = 0; i < q.length; i += QUOTE_FILES_PER_BATCH) out.push({ kind: 'quotes', label: `Quotes ${i + 1}–${Math.min(i + QUOTE_FILES_PER_BATCH, q.length)} of ${q.length}`, sourceIds: q.slice(i, i + QUOTE_FILES_PER_BATCH).map((x) => x.id) });
  return out;
}

export function buildPlan(importId: string): number {
  imports.clearBatches(importId);
  const items = sources.listByImport(importId).map((it) => ({ ...it, projectKey: projects.tagsOfSource(it.id).map((t) => t.projectId).sort().join(',') }));
  const plan = planBatches(items, (id) => sources.getSourceText(id) ?? '');
  plan.forEach((b, ord) => imports.addBatch(importId, { ord, kind: b.kind, label: b.label, sourceIds: b.sourceIds }));
  imports.setJob(importId, { totalSteps: plan.length, doneSteps: 0, progress: plan.length ? `${plan.length} batches planned.` : 'Nothing new to import.' });
  return plan.length;
}

/* ---------------- running ---------------- */

export interface RunDeps { jobs?: JobDeps; ai?: AiClient; place?: PlaceDeps }

const active = new Set<string>();
export const isRunning = (id: string): boolean => active.has(id);
/** Whether any import job is running — highlight reading is only started when nothing else is, so two never read the same highlights at once. */
export const anyRunning = (): boolean => active.size > 0;

async function addQuotesFrom(sourceId: string, ai: AiClient): Promise<{ added: number; duplicates: number }> {
  const text = sources.getSourceText(sourceId) ?? '';
  const src = sources.getSource(sourceId);
  // A Readwise export the writer worked in by hand (them `>` comments, pasted chatbot outlines): their words and the book's are sorted, chatbot text left out.
  if (looksLikeAnnotated(text)) {
    const book = await parseAnnotated(text, ai, src?.title);
    return quotes.addQuotes(book.quotes.map((q) => ({ ...q, sourceId })));
  }
  if (looksLikeReadwise(text)) {
    const book = parseReadwise(text, src?.title);
    return quotes.addQuotes(book.quotes.map((q) => ({ ...q, sourceId })));
  }
  // Kindle's own My Clippings.txt: every book in it, each highlight with the note the writer wrote at the same spot.
  if (looksLikeClippings(text)) {
    let added = 0; let duplicates = 0;
    for (const book of parseClippings(text)) { const a = quotes.addQuotes(book.quotes.map((q) => ({ ...q, sourceId }))); added += a.added; duplicates += a.duplicates; }
    return { added, duplicates };
  }
  // Any other quote file: Claude finds the quotations, and only those found word for word in the text are kept.
  let added = 0; let duplicates = 0;
  for (const c of chunkMarkdown(text, 30_000, 38_000)) {
    const piece = text.slice(c.charStart, c.charEnd);
    const r = await parseQuotes(piece, ai);
    const a = quotes.addQuotes(r.quotes.map((q) => ({ ...q, sourceId })));
    added += a.added; duplicates += a.duplicates;
  }
  return { added, duplicates };
}

export function start(importId: string, deps: RunDeps = {}): void {
  if (active.has(importId)) return;
  active.add(importId);
  imports.setJob(importId, { status: 'running' });
  void run(importId, deps).catch((e: Error) => { console.error('[import]', e); imports.setJob(importId, { status: 'error', progress: `Stopped: ${e.message}` }); }).finally(() => active.delete(importId));
}

async function run(importId: string, deps: RunDeps): Promise<void> {
  const ai = deps.ai ?? claudeClient;
  const jobs = deps.jobs ?? liveDeps;
  const total = () => imports.getJob(importId)!.totalSteps;
  let done = imports.getJob(importId)!.batches.filter((x) => x.status === 'done').length;

  // Batches run in order; after they are done a quote import plans its next stage (reading, then distilling) from what the last one produced.
  do {
  for (const b of imports.pendingBatches(importId)) {
    if (imports.jobStatus(importId) !== 'running') return; // paused
    imports.setBatch(b.id, 'running');
    imports.setJob(importId, { progress: `Batch ${b.ord + 1} of ${total()}: ${b.label}` });
    try {
      if (b.kind === 'found') {
        const { turn, done: finished } = fileSources({ sourceIds: b.sourceIds, label: b.label, importId }, jobs);
        const t = await finished;
        imports.setBatch(b.id, t.status === 'error' ? 'error' : 'done', { turnId: turn.id, note: t.status === 'error' ? t.error : t.replyMd?.slice(0, 400) ?? null });
      } else if (b.kind === 'mine') {
        const { turn, done: finished } = startPlacement(b.sourceIds[0]!, { ai, ...deps.place });
        const t = await finished;
        imports.setBatch(b.id, t.status === 'error' ? 'error' : 'done', { turnId: turn.id, note: t.status === 'error' ? t.error : t.replyMd });
      } else if (b.step) {
        const r = await quotePipeline.runStep(importId, { step: b.step as quotePipeline.Step, sourceIds: b.sourceIds, label: b.label }, { ai, jobs, place: deps.place }, (p) => imports.setJob(importId, { progress: p }));
        imports.setBatch(b.id, r.error ? 'error' : 'done', { turnId: r.turnId ?? null, note: r.error ?? r.note });
      } else {
        let added = 0; let dup = 0;
        for (const id of b.sourceIds) { const r = await addQuotesFrom(id, ai); added += r.added; dup += r.duplicates; inheritQuotes(id); }
        imports.setBatch(b.id, 'done', { note: `${added.toLocaleString('en-GB')} quotes added${dup ? `, ${dup.toLocaleString('en-GB')} already in the bank` : ''}.` });
      }
    } catch (e) {
      imports.setBatch(b.id, 'error', { note: (e as Error).message });
    }
    done += 1;
    imports.setJob(importId, { doneSteps: done });
  }
  } while (imports.jobStatus(importId) === 'running' && quotePipeline.planNext(importId));

  if (imports.jobStatus(importId) !== 'running') return;
  // Last: with entries and quotes both in, choose the few quotes to show under each section.
  if (quotes.quoteCount() > 0 && garden.listEntries().length > 0 && !quotePipeline.isLight(importId)) {
    imports.setJob(importId, { progress: 'Choosing featured quotes for each section…' });
    const { done: finished } = startTask('feature', 'Featured quotes', async (progress) => {
      const r = await featureSections({ ai, progress });
      return `Chose ${r.featured} quote${r.featured === 1 ? '' : 's'} across ${r.sections} section${r.sections === 1 ? '' : 's'}.`;
    });
    await finished;
  }
  const j = imports.getJob(importId)!;
  const failed = j.batches.filter((x) => x.status === 'error').length;
  imports.setJob(importId, { status: 'done', progress: failed ? `Finished, but ${failed} batch${failed === 1 ? '' : 'es'} failed — see below. Resume runs only the failed ones again.` : 'Finished.' });
}

export function pause(importId: string): void {
  if (imports.jobStatus(importId) === 'running') imports.setJob(importId, { status: 'paused', progress: 'Pausing after the current batch…' });
}

/** Resume: re-queues interrupted batches, and failed ones too if asked. */
export function resume(importId: string, retryFailed: boolean, deps: RunDeps = {}): void {
  if (retryFailed) for (const b of imports.getJob(importId)?.batches ?? []) if (b.status === 'error') imports.setBatch(b.id, 'pending');
  start(importId, deps);
}
