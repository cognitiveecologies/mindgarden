import * as garden from '../garden.ts';
import * as quotes from '../quotes.ts';
import * as store from '../quoteStore.ts';
import * as margins from '../margins.ts';
import * as imports from '../imports.ts';
import { getSetting, setSetting } from '../db.ts';
import { classifyWorks, readHighlights } from './quoteReading.ts';
import { embedAllQuotes, type EmbedFns } from './quoteFeature.ts';
import { fileBooks, type JobDeps } from './gardenJobs.ts';
import { placeUnits, describePlacement, type PlaceDeps } from './marginPlacer.ts';
import { writeAuthorNotes, MIN_CRAFT } from './authorNotes.ts';
import { buildStrands, MIN_QUOTES_FOR_STRANDS } from './strands.ts';
import type { AiClient } from '../agents/oneshot.ts';

/**
 * What happens to highlights after they are parsed, as steps of the same import job (so it can be paused, resumed, retried and
 * watched like any other). It runs in two stages, because the second needs the first's results:
 *   A.  works  → read  → embed        (what is each book? why was each highlight kept?)
 *   B.  distil (one librarian pass per nonfiction/hybrid book) → notes (theirs, into the margin) → authors → strands
 * The final choice of featured quotes stays in importRunner as the job's last step. Every step works on whatever is still
 * undone in the database (unclassified works, unread highlights, undistilled ideas, unplaced notes…), so re-running the
 * pipeline later — after new highlights are added, or the writer changes a book's kind — only does what is new.
 */

export type Step = 'works' | 'read' | 'embed' | 'distil' | 'notes' | 'authors' | 'strands';
export const READ_PER_BATCH = 200;

/** A book with at least this many idea-highlights waiting is worth a librarian pass of its own. */
export const OWN_PASS_MIN = 25;
/** Shorter works share a pass until it holds about this many highlights, or this many books. */
export const SHARED_PASS_HIGHLIGHTS = 90;
export const SHARED_PASS_BOOKS = 14;

/**
 * Each librarian pass has a large fixed cost (the whole textbook outline, a search and read per entry), so eight books of two
 * dozen highlights cost far more than one pass of that size. Books with plenty waiting get a pass of their own; the shorter ones are
 * pooled, in author order, into shared passes. Pure.
 */
export function groupForDistilling<T extends { work: { author: string; title: string }; waiting: number }>(list: T[]): T[][] {
  const out: T[][] = [];
  const small: T[] = [];
  for (const x of [...list].sort((a, b) => a.work.author.localeCompare(b.work.author) || a.work.title.localeCompare(b.work.title))) (x.waiting >= OWN_PASS_MIN ? out.push([x]) : small.push(x));
  let cur: T[] = []; let n = 0;
  for (const x of small) {
    if (cur.length && (n + x.waiting > SHARED_PASS_HIGHLIGHTS || cur.length >= SHARED_PASS_BOOKS)) { out.push(cur); cur = []; n = 0; }
    cur.push(x); n += x.waiting;
  }
  if (cur.length) out.push(cur);
  return out;
}

const key = (importId: string, what: string) => `import.${importId}.${what}`;

/**
 * A "light" job leaves out the steps that only make sense once, on everything: featured quotes under each section, strands and author
 * notes. Run per chunk they cost a fifth of the budget (the featured-quote step re-reads every section, and grows as the textbook grows)
 * and their results are thrown away by the next chunk — strands built on a third of the highlights are not the strands of all of them.
 * A normal job (e.g. `POST /api/quotes/read`) does them, once, at the end.
 */
export const setLight = (importId: string): void => setSetting(key(importId, 'light'), '1');
export const isLight = (importId: string): boolean => getSetting(key(importId, 'light')) === '1';

/** Marks a job as one that runs the highlight pipeline even though it has no files of its own (e.g. "read the ones already in the bank"). */
export const forcePipeline = (importId: string): void => setSetting(key(importId, 'pipeline'), '1');

function add(importId: string, step: Step, label: string, sourceIds: string[] = []): void {
  const n = imports.getJob(importId)!.batches.length;
  imports.addBatch(importId, { ord: n, kind: 'quotes', label, sourceIds, step });
}

/**
 * Plans the next stage if there is one. Returns true when it advanced (even if it added nothing — the caller then runs
 * whatever is pending and asks again), false once both stages are done or the job has nothing to do with highlights.
 */
export function planNext(importId: string): boolean {
  const job = imports.getJob(importId);
  if (!job) return false;
  const hasQuotes = job.batches.some((b) => b.kind === 'quotes' && !b.step) || getSetting(key(importId, 'pipeline')) === '1';
  if (!hasQuotes) return false;
  const stage = getSetting(key(importId, 'stage')) ?? '';

  if (stage === '') {
    store.backfillWorks();
    if (store.unclassifiedWorks(1).length) add(importId, 'works', 'Working out what kind of writing each book is');
    const unread = store.unreadCount();
    for (let i = 0; i < Math.ceil(unread / READ_PER_BATCH); i += 1) add(importId, 'read', `Reading each highlight — why you kept it (pass ${i + 1} of ${Math.ceil(unread / READ_PER_BATCH)})`);
    if (unread > 0 || quotes.quotesWithoutEmbedding(1).length) add(importId, 'embed', 'Embedding the quotes so they can be searched and grouped');
    setSetting(key(importId, 'stage'), 'A');
  } else if (stage === 'A') {
    for (const g of groupForDistilling(store.worksToDistil())) {
      const total = g.reduce((n, x) => n + x.waiting, 0);
      const label = g.length === 1
        ? `Into the textbook: “${g[0]!.work.title}”${g[0]!.work.author ? ` — ${g[0]!.work.author}` : ''} (${total} highlight${total === 1 ? '' : 's'})`
        : `Into the textbook: ${g.length} shorter works together — ${g.slice(0, 3).map((x) => `“${x.work.title}”`).join(', ')}${g.length > 3 ? '…' : ''} (${total} highlights)`;
      add(importId, 'distil', label, g.map((x) => x.work.id));
    }
    const notes = store.unplacedNotes().length;
    if (notes) add(importId, 'notes', `Placing your ${notes} note${notes === 1 ? '' : 's'} beside the textbook`);
    if (!isLight(importId)) {
      if (store.craftByAuthor(MIN_CRAFT).length) add(importId, 'authors', 'What you seem to love in each author’s writing');
      if (quotes.quoteEmbeddings().size >= MIN_QUOTES_FOR_STRANDS) add(importId, 'strands', 'Strands that run across everything you highlighted');
    }
    setSetting(key(importId, 'stage'), 'B');
  } else return false;
  imports.setJob(importId, { totalSteps: imports.getJob(importId)!.batches.length });
  return true;
}

export interface PipelineDeps { ai: AiClient; jobs: JobDeps; place?: PlaceDeps; embed?: EmbedFns }
export interface StepResult { note: string | null; turnId?: string | null; error?: string | null }

/** Places the writer's notes (written under their highlights) in the margin, each pointing at the note's own words inside its source. */
export async function placeNotes(deps: { ai: AiClient; place?: PlaceDeps }, progress: (s: string) => void): Promise<string> {
  const pending = store.unplacedNotes();
  const bySource = new Map<string, typeof pending>();
  for (const n of pending) bySource.set(n.sourceId, [...(bySource.get(n.sourceId) ?? []), n]);
  let placed = 0; let ideas = 0; let unplaced = 0;
  for (const [sourceId, notes] of bySource) {
    const units = notes.map((n) => ({ key: margins.unitKey(sourceId, n.start, n.text), start: n.start, end: n.end, text: n.text }));
    const context = new Map(notes.map((n, i) => [units[i]!.key, `“${n.quote.replace(/\s+/g, ' ').slice(0, 300)}”`]));
    const turn = garden.createTurn({ kind: 'margin', sourceId, sourceLabel: 'Your notes on highlights' });
    try {
      const r = await placeUnits(sourceId, units, { turnId: turn.id, ai: deps.ai, embed: deps.place?.embed, progress, context });
      garden.finishTurn(turn.id, describePlacement(r));
      placed += r.placed; ideas += r.ideas; unplaced += r.unplaced;
      for (const n of notes) store.markNotePlaced(n.quoteId);
    } catch (e) { garden.failTurn(turn.id, (e as Error).message); throw e; }
  }
  return `${placed} placed beside entries, ${ideas} as ideas of your own, ${unplaced} with no home yet.`;
}

export async function runStep(importId: string, b: { step: Step; sourceIds: string[]; label: string }, deps: PipelineDeps, progress: (s: string) => void): Promise<StepResult> {
  switch (b.step) {
    case 'works': {
      const r = await classifyWorks({ ai: deps.ai, progress });
      return { note: `${r.set} book${r.set === 1 ? '' : 's'} classified${r.skipped ? `, ${r.skipped} left for another pass` : ''}.` };
    }
    case 'read': {
      const r = await readHighlights({ limit: READ_PER_BATCH, ai: deps.ai, progress });
      return { note: `${r.read} read — ${r.flipped} against what their book would suggest${r.unanswered ? `, ${r.unanswered} left at their default` : ''}.` };
    }
    case 'embed': {
      const n = await embedAllQuotes(deps.embed, progress);
      return { note: `${n.toLocaleString('en-GB')} embedded.` };
    }
    case 'distil': {
      const { turns, done } = fileBooks({ workIds: b.sourceIds, importId }, deps.jobs);
      const finished = await done;
      const failed = finished.find((t) => t.status === 'error');
      return { turnId: turns[0]?.id ?? null, note: failed ? null : finished.map((t) => t.replyMd ?? '').join(' ').replace(/\s+/g, ' ').slice(0, 400), error: failed?.error ?? null };
    }
    case 'notes': return { note: await placeNotes({ ai: deps.ai, place: deps.place }, progress) };
    case 'authors': {
      const r = await writeAuthorNotes({ ai: deps.ai, progress });
      return { note: `${r.written} author note${r.written === 1 ? '' : 's'} written.` };
    }
    case 'strands': {
      const r = await buildStrands({ ai: deps.ai, progress });
      return { note: `${r.strands} strands across ${r.quotes.toLocaleString('en-GB')} highlights.` };
    }
  }
}
