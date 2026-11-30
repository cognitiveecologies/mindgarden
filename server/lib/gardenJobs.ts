import * as garden from '../garden.ts';
import * as sources from '../sources.ts';
import { runAgent, describeResult, type RuntimeEvent } from '../agents/runtime.ts';
import * as projects from '../projects.ts';
import { librarianSpec, buildPastePrompt, buildReorganisePrompt, buildCondensePrompt, buildBooksPrompt, MAX_PASTE_CHARS, type ProjectContext } from '../agents/librarian.ts';
import * as qstore from '../quoteStore.ts';
import { afterFiling, type LinkDeps } from './projectLinker.ts';
import { ensureEntryEmbeddings, liveEmbedder, type EntryEmbedder } from './gardenSearch.ts';
import { enqueue } from './jobQueue.ts';
import type { GardenTurn, ProjectRole, Source } from '../../shared/types.ts';

/**
 * Running the librarian as a background job: the request returns at once with a
 * `running` turn and the page polls it. Runs on the shared queue (one Claude job
 * at a time), so three pastes in a row are filed in order, each seeing the
 * textbook as the last left it. Whatever the librarian filed before a failure
 * is kept — and logged, so the turn can be undone — rather than rolled back
 * behind the writer's back.
 */

export class PasteError extends Error {}

/** Produces the librarian's events for a prompt, writing to the textbook under `ctx`. Injected so tests can stand in for Claude. */
export type LibrarianRunner = (ctx: garden.ChangeCtx, prompt: string, condensing: boolean, evidence?: Map<string, string>) => AsyncGenerator<RuntimeEvent>;
export interface JobDeps { run: LibrarianRunner; embed: EntryEmbedder; link?: LinkDeps }
export const liveDeps: JobDeps = { run: (ctx, prompt, condensing, evidence) => runAgent(librarianSpec(ctx, liveEmbedder, condensing, evidence ?? null), prompt), embed: liveEmbedder };

async function execute(turn: GardenTurn, prompt: string, deps: JobDeps, evidence?: Map<string, string>): Promise<void> {
  const ctx: garden.ChangeCtx = { actor: 'claude', turnId: turn.id };
  const chunks: string[] = [];
  let subtype = 'error_no_result';
  let detail: string | undefined;
  let steps = 0;

  try {
    for await (const e of deps.run(ctx, prompt, turn.kind === 'condense', evidence)) {
      if (e.type === 'text') chunks.push(e.text);
      else if (e.type === 'tool') {
        steps += 1;
        const changes = garden.listChanges(turn.id).length;
        garden.setTurnProgress(turn.id, changes > 0 ? `Filing… (${changes} change${changes === 1 ? '' : 's'} so far)` : `Reading the textbook… (step ${steps})`);
      } else { subtype = e.resultSubtype; detail = e.detail; }
    }
  } catch (error) {
    console.error(`[garden ${turn.kind}]`, error);
    garden.failTurn(turn.id, `Something went wrong: ${(error as Error).message}. Anything filed before it stopped is kept and can be undone.`);
    return;
  }

  // Whatever was filed gets embedded so the next search (and the next paste) can find it.
  try { await ensureEntryEmbeddings(deps.embed, garden.entriesTouchedBy(turn.id)); } catch (e) { console.error('[garden embeddings]', (e as Error).message); }
  // The project layer: what came from a tagged source joins its projects; then the garden looks for more.
  if (turn.kind === 'paste' && garden.listChanges(turn.id).length > 0) afterFiling(turn.id, { embed: deps.embed, ...deps.link });

  const problem = describeResult(subtype, detail);
  if (problem) {
    const filed = garden.listChanges(turn.id).length;
    garden.failTurn(turn.id, `${problem}${filed > 0 ? ` (${filed} change${filed === 1 ? ' was' : 's were'} made before it stopped — they're kept, and you can undo this.)` : ''}`);
    return;
  }
  garden.finishTurn(turn.id, chunks.join('\n\n').trim() || 'Done.');
}

/** The librarian is given sources this way: each one labelled, so a batch of files stays attributable to its file. */
export function sourceBlock(s: Pick<Source, 'title' | 'folder' | 'writtenOn'>, text: string): string {
  return `=== ${s.folder ? `${s.folder} / ` : ''}${s.title}${s.writtenOn ? ` (written ${s.writtenOn})` : ''} ===\n${text}`;
}

export interface FoundInput { text: string; label?: string | null; writtenOn?: string | null; projectIds?: string[]; role?: ProjectRole }

/** The projects a set of sources is tagged with, as the librarian is told about them. */
export function projectsOfSources(sourceIds: string[]): ProjectContext[] {
  const ids = [...new Set(sourceIds.flatMap((id) => projects.tagsOfSource(id.split('@')[0]!).map((t) => t.projectId)))];
  return ids.map((id) => projects.getProject(id)).filter((p) => !!p).map((p) => ({ title: p!.title, brief: p!.briefMd.trim() || p!.summaryMd }));
}

/** Tags a newly added source with the projects the writer chose for it. */
export function tagNew(sourceId: string, projectIds: string[] | undefined, role: ProjectRole = 'for'): void {
  for (const pid of projectIds ?? []) projects.tagSource(sourceId, pid, role);
}

/** A paste (or one uploaded file) of something the writer found: stored word for word, then filed. */
export function startPaste(input: FoundInput, deps: JobDeps = liveDeps): GardenTurn {
  const text = input.text.replace(/\r\n?/g, '\n').trim();
  if (!text) throw new PasteError('Paste some text first.');
  if (text.length > MAX_PASTE_CHARS) throw new PasteError(`That is ${text.length.toLocaleString('en-GB')} characters — over the ${MAX_PASTE_CHARS.toLocaleString('en-GB')} limit for one go. Split it at a natural break and add the parts one after another, or use Import for a big pile.`);
  const title = input.label?.trim() || `Pasted ${new Date().toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}`;
  const { source } = sources.createSource({ kind: 'found', title, textMd: text, origin: 'paste', writtenOn: input.writtenOn ?? null });
  tagNew(source.id, input.projectIds, input.role);
  const turn = garden.createTurn({ kind: 'paste', sourceId: source.id, sourceLabel: title });
  enqueue(() => execute(turn, buildPastePrompt({ sourceLabel: title, text, projects: projectsOfSources([source.id]) }), deps));
  return turn;
}

/** Several already-stored sources filed in one librarian turn (an import batch). Resolves when the turn has finished. */
export function fileSources(input: { sourceIds: string[]; label: string; importId: string }, deps: JobDeps = liveDeps): { turn: GardenTurn; done: Promise<GardenTurn> } {
  const turn = garden.createTurn({ kind: 'paste', sourceLabel: input.label, importId: input.importId });
  const done = new Promise<GardenTurn>((resolve) => {
    enqueue(async () => {
      // An id may carry a slice ("id@from-to") when one long source was split across batches.
      const blocks = input.sourceIds.map((ref) => {
        const [id, range] = ref.split('@');
        const s = sources.getSource(id!); const t = sources.getSourceText(id!);
        if (!s || !t) return '';
        const [from, to] = range ? range.split('-').map(Number) : [0, t.length];
        return sourceBlock(s, t.slice(from, to));
      }).filter(Boolean);
      await execute(turn, buildPastePrompt({ sourceLabel: input.label, text: blocks.join('\n\n'), projects: projectsOfSources(input.sourceIds) }), deps);
      resolve(garden.getTurn(turn.id)!);
    });
  });
  return { turn, done };
}

export function startReorganise(deps: JobDeps = liveDeps): GardenTurn {
  if (garden.listSections().length === 0) throw new PasteError('The textbook is empty — there is nothing to reorganise yet.');
  const turn = garden.createTurn({ kind: 'reorganise' });
  enqueue(() => execute(turn, buildReorganisePrompt(), deps));
  return turn;
}

export function startCondense(deps: JobDeps = liveDeps): GardenTurn {
  if (garden.listEntries().length === 0) throw new PasteError('The textbook is empty — there is nothing to condense yet.');
  const turn = garden.createTurn({ kind: 'condense' });
  enqueue(() => execute(turn, buildCondensePrompt(), deps));
  return turn;
}

/**
 * A non-librarian job (weaving themes, dating entries, featuring quotes) as a turn on the shared queue, so the page can
 * poll it the same way. `fn` reports progress and returns the sentence shown when it is done.
 */
export function startTask(kind: GardenTurn['kind'], label: string, fn: (progress: (s: string) => void) => Promise<string>): { turn: GardenTurn; done: Promise<GardenTurn> } {
  const turn = garden.createTurn({ kind, sourceLabel: label });
  const done = new Promise<GardenTurn>((resolve) => {
    enqueue(async () => {
      try { garden.finishTurn(turn.id, await fn((s) => garden.setTurnProgress(turn.id, s))); }
      catch (e) { garden.failTurn(turn.id, (e as Error).message); }
      resolve(garden.getTurn(turn.id)!);
    });
  });
  return { turn, done };
}

const BOOK_CHARS = 60_000;

/**
 * Distils the idea highlights of one work into the textbook: the highlights (numbered, verbatim, with the writer's own notes
 * marked as theirs) go to the librarian, which files what they say by domain and links the ones it draws on as evidence.
 * A long book is done in several turns (each sees what the last filed), and every turn is its own undo. A highlight is
 * marked distilled only once its turn finished cleanly, so a failure is simply tried again; undoing a turn frees them.
 */
export function fileBook(input: { workId: string; importId?: string | null }, deps: JobDeps = liveDeps): { turns: GardenTurn[]; done: Promise<GardenTurn[]> } {
  return fileBooks({ workIds: [input.workId], importId: input.importId }, deps);
}

/**
 * The same for several short books at once: their highlights share one librarian pass (each pass has a large fixed cost), each book
 * headed with its own title and author. A single long book is still split across turns; a turn's undo frees only what it consumed.
 */
export function fileBooks(input: { workIds: string[]; importId?: string | null }, deps: JobDeps = liveDeps): { turns: GardenTurn[]; done: Promise<GardenTurn[]> } {
  const works = input.workIds.map((id) => qstore.getWork(id)).filter((w): w is NonNullable<typeof w> => !!w);
  if (works.length === 0) throw new PasteError('Those books no longer exist.');
  type Item = { work: (typeof works)[number]; q: ReturnType<typeof qstore.undistilledIdeas>[number] };
  const items: Item[] = works.flatMap((work) => qstore.undistilledIdeas(work.id).map((q) => ({ work, q })));
  const chunks: Item[][] = [];
  let cur: Item[] = []; let chars = 0;
  for (const it of items) {
    if (cur.length && chars + it.q.text.length > BOOK_CHARS) { chunks.push(cur); cur = []; chars = 0; }
    cur.push(it); chars += it.q.text.length + (it.q.note?.length ?? 0);
  }
  if (cur.length) chunks.push(cur);
  const turns: GardenTurn[] = [];
  const finished: Promise<GardenTurn>[] = [];
  chunks.forEach((chunk, i) => {
    const titles = [...new Map(chunk.map((it) => [it.work.id, it.work.title])).values()];
    const label = `Highlights from ${titles.length === 1 ? `“${titles[0]}”` : `${titles.length} books: ${titles.slice(0, 3).map((t) => `“${t}”`).join(', ')}${titles.length > 3 ? '…' : ''}`}${chunks.length > 1 ? ` (${i + 1} of ${chunks.length})` : ''}`;
    const turn = garden.createTurn({ kind: 'paste', sourceLabel: label, importId: input.importId ?? null });
    turns.push(turn);
    finished.push(new Promise<GardenTurn>((resolve) => {
      enqueue(async () => {
        const groups = [...new Map(chunk.map((it) => [it.work.id, it.work])).values()].map((w) => ({ work: w, quotes: chunk.filter((it) => it.work.id === w.id).map((it) => it.q) }));
        const { prompt, evidence } = buildBooksPrompt(groups);
        await execute(turn, prompt, deps, evidence);
        const t = garden.getTurn(turn.id)!;
        if (t.status === 'done') qstore.markDistilled(chunk.map((it) => it.q.id), turn.id);
        resolve(t);
      });
    }));
  });
  return { turns, done: Promise.all(finished) };
}
