import { z } from 'zod';
import * as garden from '../garden.ts';
import * as sources from '../sources.ts';
import * as margins from '../margins.ts';
import { chunkMarkdown } from './chunking.ts';
import { ownUnits } from './ownVoice.ts';
import { cosine } from './embeddings.ts';
import { ensureEntryEmbeddings, liveEmbedder, type EntryEmbedder } from './gardenSearch.ts';
import { claudeClient, type AiClient } from '../agents/oneshot.ts';
import { enqueue } from './jobQueue.ts';
import { afterFiling } from './projectLinker.ts';
import type { GardenEntry, GardenTurn } from '../../shared/types.ts';

/**
 * Placing the writer's own writing beside the textbook. The source is cut into
 * units; each unit gets its few closest entries by meaning; Claude (sonnet)
 * decides, for each, whether it is a response to one of those entries (a margin
 * note beside it), the start of an idea of their own with no entry yet (an
 * own-idea, filed beside the nearest section), or has no home yet. Claude only
 * *places*: `applyPlacement` checks the answer against the units and entries
 * that really exist, so every unit lands exactly once and an invented id is
 * ignored.
 */

export const MIN_UNIT_CHARS = 30;
const BATCH_CHARS = 14_000;
const CANDIDATES = 6;
const MIN_SIMILARITY = 0.3;

export function unitsOf(sourceId: string, text: string): margins.Unit[] {
  return chunkMarkdown(text, 500, 1100)
    .filter((c) => c.text.trim().length >= MIN_UNIT_CHARS)
    .map((c) => ({ key: margins.unitKey(sourceId, c.charStart, c.text), start: c.charStart, end: c.charEnd, text: text.slice(c.charStart, c.charEnd) }));
}

const answerSchema = z.object({
  placements: z.array(z.object({
    unit: z.string(),
    kind: z.enum(['entry', 'idea', 'none']),
    entry: z.string().nullish(),
    ownEntry: z.string().nullish(),
    newIdea: z.object({ title: z.string(), section: z.string().nullish() }).nullish(),
    gist: z.string().nullish(),
    supersedes: z.array(z.string()).nullish(),
  })),
});
export type PlacementAnswer = z.infer<typeof answerSchema>;

export interface BatchContext {
  /** Prompt ids → real ids, for the units, entries, sections, own entries and earlier margin notes this batch showed Claude. */
  units: Map<string, margins.Unit>;
  entries: Map<string, string>;
  sections: Map<string, string>;
  ownEntries: Map<string, string>;
  earlier: Map<string, { id: string; date: string }>;
}

export interface Applied { placed: number; ideas: number; unplaced: number; ignored: number; superseded: number; /** pasted (not theirs) pieces left out of a mixed note */ leftOut?: number }

/**
 * Applies Claude's answer, trusting nothing in it: unknown ids fall back to "no
 * home yet", and every unit in the batch ends up with exactly one margin row.
 */
export function applyPlacement(answer: PlacementAnswer, ctx: BatchContext, sourceId: string, sourceDate: string, turnId: string | null): Applied {
  const out: Applied = { placed: 0, ideas: 0, unplaced: 0, ignored: 0, superseded: 0 };
  const done = new Set<string>();
  const newIdeas = new Map<string, string>();
  for (const p of answer.placements) {
    const unit = ctx.units.get(p.unit);
    if (!unit || done.has(p.unit)) { out.ignored += 1; continue; }
    done.add(p.unit);
    const gist = (p.gist ?? '').trim();
    let entryId: string | null = null;
    let ownEntryId: string | null = null;
    let sectionHint: string | null = null;
    if (p.kind === 'entry') entryId = ctx.entries.get(p.entry ?? '') ?? null;
    else if (p.kind === 'idea') {
      ownEntryId = ctx.ownEntries.get(p.ownEntry ?? '') ?? null;
      if (!ownEntryId && p.newIdea?.title.trim()) {
        const section = ctx.sections.get(p.newIdea.section ?? '') ?? null;
        const k = p.newIdea.title.trim().toLowerCase();
        ownEntryId = newIdeas.get(k) ?? margins.createOwnEntry({ sectionId: section, title: p.newIdea.title, gist, turnId });
        newIdeas.set(k, ownEntryId);
      }
    }
    if (!entryId && !ownEntryId && p.newIdea?.section) sectionHint = ctx.sections.get(p.newIdea.section) ?? null;
    const id = margins.addMargin({ turnId, sourceId, unit, entryId, ownEntryId, sectionHintId: sectionHint, gist: gist || unit.text.replace(/\s+/g, ' ').slice(0, 90) });
    if (!id) continue;
    if (entryId) out.placed += 1; else if (ownEntryId) out.ideas += 1; else out.unplaced += 1;
    // A note dated no earlier than the ones it supersedes marks them "earlier": still shown, but no longer the current position.
    for (const s of p.supersedes ?? []) {
      const old = ctx.earlier.get(s);
      if (old && old.date <= sourceDate) { margins.markEarlier(old.id); out.superseded += 1; }
    }
  }
  // Anything Claude skipped still gets a row, so nothing they wrote disappears from the margin.
  for (const [pid, unit] of ctx.units) {
    if (done.has(pid)) continue;
    if (margins.addMargin({ turnId, sourceId, unit, entryId: null, ownEntryId: null, sectionHintId: null, gist: unit.text.replace(/\s+/g, ' ').slice(0, 90) })) out.unplaced += 1;
  }
  return out;
}

const SYSTEM = `You help the writer place their OWN writing beside a textbook of what they have learned. The textbook is made of entries (condensed knowledge they gathered from elsewhere), grouped into sections by domain. Their own writing — essays, reflections, notes — goes in a margin column beside the entries it responds to.

You will be given passages of their writing ("units", u1, u2…). For each, decide:
- kind "entry": it responds to, reacts to, applies or builds on one of the candidate entries (e1, e2…) shown for it. Give that entry id.
- kind "idea": it develops an idea of their OWN that none of the candidates covers. Either join an existing own-idea (o1, o2…) or start a new one with a short title (a noun phrase naming the idea, in their terms) and, if you can, the section (s1, s2…) it sits nearest to.
- kind "none": it is administrative, a fragment, or too slight to place.
Also give a one-line "gist" (under 25 words, in their terms — a faithful label, not commentary). If a unit reframes or replaces an earlier margin note shown under an entry (m1, m2…), list that id in "supersedes".
Never invent ids. Never rewrite their words — you only point.`;

function entryCandidates(units: margins.Unit[], vectors: Float32Array[], entryVecs: Map<string, Float32Array>, entries: Map<string, GardenEntry>): GardenEntry[][] {
  return vectors.map((v) => [...entryVecs]
    .map(([id, ev]) => ({ id, score: cosine(v, ev) }))
    .filter((x) => x.score >= MIN_SIMILARITY && entries.has(x.id))
    .sort((a, b) => b.score - a.score).slice(0, CANDIDATES).map((x) => entries.get(x.id)!))
    .slice(0, units.length);
}

/** Places every not-yet-placed passage of one source. Returns counts. */
export async function placeSource(sourceId: string, opts: { turnId: string | null; ai?: AiClient; embed?: EntryEmbedder; progress?: (s: string) => void } ): Promise<Applied> {
  const src = sources.getSource(sourceId);
  const text = sources.getSourceText(sourceId);
  if (!src || text === null) throw new Error('That source no longer exists.');
  const placed = margins.placedUnitKeys(sourceId);
  // A note with chatbot text pasted into it: only their own pieces are placed (see ownVoice.ts). Otherwise the whole note, as always.
  const own = await ownUnits(sourceId, src.title, text, opts.ai ?? claudeClient, MIN_UNIT_CHARS);
  if (own) opts.progress?.(`“${src.title}”: ${own.hers} of their pieces kept, ${own.left} pasted pieces left out…`);
  const units = (own ? own.units : unitsOf(sourceId, text)).filter((u) => !placed.has(u.key));
  const r = await placeUnits(sourceId, units, opts);
  return own ? { ...r, leftOut: own.left } : r;
}

/**
 * Places GIVEN units of a source beside the textbook. `placeSource` hands it the paragraphs of their writing; a highlight's
 * note hands it just the note's character range, with `context` (the highlight it is written under) so the placer
 * can tell what the note responds to. Everything else — candidate entries by meaning, validation, verbatim pointers — is shared.
 */
export async function placeUnits(sourceId: string, units: margins.Unit[], opts: { turnId: string | null; ai?: AiClient; embed?: EntryEmbedder; progress?: (s: string) => void; context?: Map<string, string> }): Promise<Applied> {
  const ai = opts.ai ?? claudeClient;
  const embed = opts.embed ?? liveEmbedder;
  const src = sources.getSource(sourceId);
  if (!src) throw new Error('That source no longer exists.');
  const date = sources.sourceDate(src);
  const total: Applied = { placed: 0, ideas: 0, unplaced: 0, ignored: 0, superseded: 0 };
  const fresh = units.filter((u) => !margins.placedUnitKeys(sourceId).has(u.key));
  if (fresh.length === 0) return total;
  units = fresh;

  await ensureEntryEmbeddings(embed);
  const entryVecs = garden.entryEmbeddings();
  const entries = new Map(garden.listEntries().map((e) => [e.id, e]));
  const vectors = entries.size ? await embed.passages(units.map((u) => `${opts.context?.get(u.key) ?? ''} ${u.text}`.trim().slice(0, 1800))) : units.map(() => new Float32Array(0));
  const candidates = entries.size ? entryCandidates(units, vectors, entryVecs, entries) : units.map(() => []);

  // Cut into batches of units.
  const batches: number[][] = [];
  let cur: number[] = []; let chars = 0;
  units.forEach((u, i) => { if (cur.length && chars + u.text.length > BATCH_CHARS) { batches.push(cur); cur = []; chars = 0; } cur.push(i); chars += u.text.length; });
  if (cur.length) batches.push(cur);

  const sections = garden.listSections();
  for (const [bi, idxs] of batches.entries()) {
    opts.progress?.(`Placing “${src.title}” beside the textbook… (${bi + 1} of ${batches.length})`);
    const ctx: BatchContext = { units: new Map(), entries: new Map(), sections: new Map(), ownEntries: new Map(), earlier: new Map() };
    const entryIdOf = new Map<string, string>(); // real → prompt id
    const sectionLines = sections.map((s, i) => { ctx.sections.set(`s${i + 1}`, s.id); return `s${i + 1}: ${garden.sectionPath(s.id, sections)}`; });
    const own = margins.listOwnEntries();
    const ownLines = own.map((o, i) => { ctx.ownEntries.set(`o${i + 1}`, o.id); return `o${i + 1}: ${o.title}`; });
    const shownEntryIds = [...new Set(idxs.flatMap((i) => candidates[i]!.map((e) => e.id)))];
    const earlierOn = margins.marginsOnEntries(shownEntryIds);
    let mcount = 0;
    const blocks = idxs.map((i, n) => {
      const pid = `u${n + 1}`;
      ctx.units.set(pid, units[i]!);
      const cands = candidates[i]!.map((e) => {
        let eid = entryIdOf.get(e.id);
        if (!eid) { eid = `e${entryIdOf.size + 1}`; entryIdOf.set(e.id, eid); ctx.entries.set(eid, e.id); }
        const prior = (earlierOn.get(e.id) ?? []).slice(-3).map((m) => { mcount += 1; ctx.earlier.set(`m${mcount}`, { id: m.id, date: m.date }); return `      margin m${mcount} (${m.date}): ${m.gist}`; });
        return `    ${eid}: ${e.title} — ${e.bodyMd.replace(/\s+/g, ' ').slice(0, 220)}…${prior.length ? `\n${prior.join('\n')}` : ''}`;
      });
      const about = opts.context?.get(units[i]!.key);
      return `${pid}:${about ? `\n  (this is the writer's own note, written under a highlight: ${about})` : ''}\n${units[i]!.text}\n  candidate entries:\n${cands.join('\n') || '    (none close enough)'}`;
    });
    const prompt = [
      `Their writing is titled “${src.title}”, dated ${date}.`,
      '', 'Sections:', sectionLines.join('\n') || '(none yet)', '', 'Their existing own-ideas:', ownLines.join('\n') || '(none yet)', '',
      'Units:', blocks.join('\n\n'), '',
      'Reply with ONLY JSON: {"placements":[{"unit":"u1","kind":"entry","entry":"e2","gist":"…","supersedes":[]},{"unit":"u2","kind":"idea","newIdea":{"title":"…","section":"s3"},"gist":"…"},{"unit":"u3","kind":"none","gist":"…"}]} — one placement per unit.',
    ].join('\n');
    const answer = await ai.json(prompt, answerSchema, { model: 'sonnet', system: SYSTEM });
    const r = applyPlacement(answer, ctx, sourceId, date, opts.turnId);
    for (const k of ['placed', 'ideas', 'unplaced', 'ignored', 'superseded'] as const) total[k] += r[k];
  }
  return total;
}

export interface PlaceDeps { ai?: AiClient; embed?: EntryEmbedder }

/** Places a source as a background job on the shared queue; the turn can be polled and undone. */
export function startPlacement(sourceId: string, deps: PlaceDeps = {}): { turn: GardenTurn; done: Promise<GardenTurn> } {
  const src = sources.getSource(sourceId);
  if (!src) throw new Error('That source no longer exists.');
  const turn = garden.createTurn({ kind: 'margin', sourceId, sourceLabel: src.title });
  const done = new Promise<GardenTurn>((resolve) => {
    enqueue(async () => {
      try {
        const r = await placeSource(sourceId, { turnId: turn.id, ...deps, progress: (s) => garden.setTurnProgress(turn.id, s) });
        garden.finishTurn(turn.id, describePlacement(r));
        if (r.placed + r.ideas + r.unplaced > 0) afterFiling(turn.id, deps);
      } catch (e) {
        garden.failTurn(turn.id, `${(e as Error).message}`);
      }
      resolve(garden.getTurn(turn.id)!);
    });
  });
  return { turn, done };
}

export function describePlacement(r: Applied): string {
  const bits = [
    r.placed && `${r.placed} passage${r.placed === 1 ? '' : 's'} placed beside the entr${r.placed === 1 ? 'y' : 'ies'} they respond to`,
    r.ideas && `${r.ideas} developing ideas of your own`,
    r.unplaced && `${r.unplaced} with no home yet`,
    r.superseded && `${r.superseded} earlier note${r.superseded === 1 ? '' : 's'} marked as superseded`,
  ].filter(Boolean);
  const left = r.leftOut ? ` ${r.leftOut} pasted piece${r.leftOut === 1 ? '' : 's'} (not yours) left out.` : '';
  return bits.length ? `Placed your writing: ${bits.join('; ')}.${left}` : r.leftOut ? `None of this note was recognised as your own writing.${left}` : 'Nothing new to place — it was already in the margin.';
}
