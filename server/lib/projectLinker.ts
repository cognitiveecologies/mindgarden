import { createHash } from 'node:crypto';
import { z } from 'zod';
import * as garden from '../garden.ts';
import * as sources from '../sources.ts';
import * as margins from '../margins.ts';
import * as quotes from '../quotes.ts';
import * as projects from '../projects.ts';
import { getDb, packEmbedding, unpackEmbedding } from '../db.ts';
import { cosine, EMBEDDING_MODEL } from './embeddings.ts';
import { ensureEntryEmbeddings, liveEmbedder, type EntryEmbedder } from './gardenSearch.ts';
import { embedAllQuotes } from './quoteFeature.ts';
import { claudeClient, type AiClient } from '../agents/oneshot.ts';
import { startTask } from './gardenJobs.ts';
import type { GardenTurn, LinkTarget, Project } from '../../shared/types.ts';

/**
 * How the project layer grows — three ways, from most to least certain:
 *
 *  1. **Inheritance (code).** Whatever the librarian files or extends from a tagged
 *     source, whatever margin notes are cut from it, and whatever quotes come from
 *     it, are linked to the source's projects. `inheritFromTurn` after each job;
 *     `backfillSource` when the writer tags something that is already in the garden.
 *  2. **The garden's eye (sonnet), after every filing.** `scoutTurn` checks what the
 *     turn just filed against every active project and suggests the ones that bear on it.
 *  3. **Back-reading (sonnet), across the whole garden.** `backReadProject` ranks every
 *     entry, own idea and quote against the project and asks Claude which belong.
 *
 * Claude only points: it answers with *numbers* from a list it was shown, and
 * `applyProjectLinks` keeps only those (the pattern of `chooseFeatured`). Its links
 * are suggestions — shown at once, marked, with a reason — and anything the writer
 * dismissed is never suggested again.
 */

/* ---------------- 1. inheritance (code) ---------------- */

/** Links what a turn made to the projects its sources are tagged with. Returns how many links it made. */
export function inheritFromTurn(turnId: string): number {
  const srcIds = projects.sourcesOfTurn(turnId);
  const tagged = srcIds.map((id) => ({ id, tags: projects.tagsOfSource(id) })).filter((s) => s.tags.length > 0);
  if (tagged.length === 0) return 0;
  const projectIds = [...new Set(tagged.flatMap((s) => s.tags.map((t) => t.projectId)))];
  const label = tagged.length === 1 ? `“${sources.getSource(tagged[0]!.id)?.title ?? 'a tagged source'}”` : `${tagged.length} tagged sources`;
  const made = margins.madeByTurn(turnId);
  const targets: [LinkTarget, string][] = [
    ...garden.entriesTouchedBy(turnId).map((id) => ['entry', id] as [LinkTarget, string]),
    ...made.margins.map((id) => ['margin', id] as [LinkTarget, string]),
    ...made.ownEntries.map((id) => ['own_entry', id] as [LinkTarget, string]),
  ];
  let n = 0;
  for (const pid of projectIds) for (const [target, id] of targets) {
    if (projects.link(pid, target, id, { origin: 'source', reason: `Filed from ${label}`, turnId }) !== 'unchanged') n += 1;
  }
  return n;
}

/** Quotes that came from a tagged source (an imported highlights file) join its projects. */
export function inheritQuotes(sourceId: string, turnId: string | null = null): number {
  const tags = projects.tagsOfSource(sourceId);
  let n = 0;
  for (const t of tags) for (const q of quotes.quoteIdsFromSource(sourceId)) if (projects.link(t.projectId, 'quote', q, { origin: 'source', reason: 'From a tagged highlights file', turnId }) !== 'unchanged') n += 1;
  return n;
}

/**
 * The writer tagged a source that is already in the garden: link everything that came from it — entries its turns
 * created or extended, its margin notes and own ideas, its quotes. Recorded as a `link` turn so it can be undone.
 */
export function backfillSource(sourceId: string, projectId: string): { turn: GardenTurn; linked: number } {
  const src = sources.getSource(sourceId);
  const turn = garden.createTurn({ kind: 'link', sourceId, sourceLabel: `Linked “${src?.title ?? 'a source'}” to ${projects.getProject(projectId)?.title ?? 'a project'}` });
  const linked = linkFromSource(sourceId, projectId, turn.id);
  garden.finishTurn(turn.id, linked ? `Linked ${linked} thing${linked === 1 ? '' : 's'} that came from it.` : 'Nothing in the garden has come from it yet — what is filed from it from now on will be linked.');
  return { turn: garden.getTurn(turn.id)!, linked };
}

/** Links everything that came from a source to a project (under `turnId`, if any). */
export function linkFromSource(sourceId: string, projectId: string, turnId: string | null): number {
  const src = sources.getSource(sourceId);
  const reason = `From “${src?.title ?? 'a tagged source'}”`;
  const fromMargin = margins.fromSource(sourceId);
  const targets: [LinkTarget, string][] = [
    ...projects.entriesFromSource(sourceId).map((e) => ['entry', e.id] as [LinkTarget, string]),
    ...fromMargin.margins.map((id) => ['margin', id] as [LinkTarget, string]),
    ...fromMargin.ownEntries.map((id) => ['own_entry', id] as [LinkTarget, string]),
    ...quotes.quoteIdsFromSource(sourceId).map((id) => ['quote', id] as [LinkTarget, string]),
  ];
  let linked = 0;
  for (const [target, id] of targets) if (projects.link(projectId, target, id, { origin: 'source', reason, turnId }) !== 'unchanged') linked += 1;
  return linked;
}

/* ---------------- the project's profile ---------------- */

/** What the project is about, as text to compare the garden against: their words, the garden's summary, and what is already confirmed in it. */
export function profileText(p: Project): string {
  const entries = new Map(garden.listEntries().map((e) => [e.id, e]));
  const confirmed = projects.linksFor(p.id).filter((l) => l.target === 'entry' && l.status === 'confirmed').map((l) => entries.get(l.targetId)).filter((e) => !!e);
  return [p.title, p.briefMd, p.summaryMd, ...confirmed.slice(0, 30).map((e) => `${e!.title}${e!.concepts.length ? ` (${e!.concepts.slice(0, 4).join(', ')})` : ''}`)]
    .filter((s) => s.trim()).join('\n').slice(0, 2400);
}

/** Which version of the writer's own description (and the garden's summary of their notes) a judgement was made against. */
export const basisOf = (p: Project): string => createHash('sha1').update(`${p.title}\n${p.briefMd.trim()}\n${p.summaryMd.trim()}`).digest('hex').slice(0, 16);

/** The project's profile vector, re-embedded only when the profile text changes. */
export async function profileVector(p: Project, embed: EntryEmbedder): Promise<Float32Array> {
  const text = profileText(p);
  const hash = createHash('sha1').update(text).digest('hex');
  const row = getDb().prepare('SELECT vec, profile_hash FROM project_embedding WHERE project_id = ?').get(p.id) as { vec: Uint8Array; profile_hash: string } | undefined;
  if (row && row.profile_hash === hash) return unpackEmbedding(row.vec);
  const vec = await embed.query(text);
  getDb().prepare('INSERT INTO project_embedding (project_id, vec, profile_hash, model) VALUES (?,?,?,?) ON CONFLICT(project_id) DO UPDATE SET vec = excluded.vec, profile_hash = excluded.profile_hash, model = excluded.model')
    .run(p.id, packEmbedding(vec), hash, EMBEDDING_MODEL);
  return vec;
}

/** The average of the confirmed entries' vectors (normalised) — reaches material close to what is already in the project, however it is worded. */
export function centroid(vectors: Float32Array[]): Float32Array | null {
  if (vectors.length === 0) return null;
  const out = new Float32Array(vectors[0]!.length);
  for (const v of vectors) for (let i = 0; i < out.length; i++) out[i] += v[i]!;
  const norm = Math.sqrt(out.reduce((n, x) => n + x * x, 0)) || 1;
  for (let i = 0; i < out.length; i++) out[i] /= norm;
  return out;
}

/* ---------------- ranking (pure) ---------------- */

export interface CandidateItem { key: string; vec: Float32Array; terms?: string[] }
export interface Ranked { key: string; score: number }

/**
 * Scores each item against the project: the better of its closeness to the project's profile and to the centroid
 * of what is already confirmed, plus a small bonus per thinker or concept it shares with the confirmed entries.
 * Items already linked or dismissed (`exclude`) are left out.
 */
export function rankCandidates(items: CandidateItem[], profile: Float32Array, centre: Float32Array | null, sharedTerms: Set<string>, exclude: Set<string>, limit: number, minScore = 0): Ranked[] {
  return items
    .filter((it) => !exclude.has(it.key))
    .map((it) => {
      const bonus = Math.min(0.06, 0.02 * (it.terms ?? []).filter((t) => sharedTerms.has(t.toLowerCase())).length);
      return { key: it.key, score: Math.max(cosine(profile, it.vec), centre ? cosine(centre, it.vec) - CENTROID_OFFSET : -1) + bonus };
    })
    .filter((r) => r.score >= minScore)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);
}
/** Passage-to-passage similarity runs higher than query-to-passage; this puts the centroid score on the profile's scale. */
export const CENTROID_OFFSET = 0.15;

/* ---------------- Claude's judgement (by number only) ---------------- */

const judgeSchema = z.object({ links: z.array(z.object({ n: z.number().int(), reason: z.string().nullish(), strength: z.enum(['core', 'related']).nullish() })) });
export type JudgeAnswer = z.infer<typeof judgeSchema>;

export interface ShortItem { target: LinkTarget; id: string; line: string }

/** Applies Claude's answer, trusting nothing in it: only numbers it was shown, each once; `link` refuses anything dismissed. */
export function applyProjectLinks(answer: JudgeAnswer, shortlist: ShortItem[], projectId: string, turnId: string | null): number {
  const seen = new Set<number>();
  let made = 0;
  for (const l of answer.links) {
    if (!Number.isInteger(l.n) || l.n < 1 || l.n > shortlist.length || seen.has(l.n)) continue;
    seen.add(l.n);
    const item = shortlist[l.n - 1]!;
    const reason = (l.reason ?? '').replace(/\s+/g, ' ').trim().slice(0, 200) || null;
    if (projects.link(projectId, item.target, item.id, { origin: 'garden', reason, strength: l.strength ?? 'related', turnId }) === 'created') made += 1;
  }
  return made;
}

const JUDGE_SYSTEM = `You help the writer see which parts of the textbook of their mind bear on one of their own projects. You are given the project — their description of it, and a summary of their notes about it — and a numbered list of items from the textbook: entries (knowledge they have gathered, condensed), ideas of their own, and quotations.
Choose the items that genuinely bear on the project: material it could use, build on, argue with, or that frames its questions. Be selective — the chosen items will be gathered into the project's own book, so pick what someone working on this project would want there, not everything that could be connected by a stretch. Usually that is a minority of the items shown. Leave out anything that only shares a word or a broad topic, and anything that touches one of the project's themes only in the abstract (a general definition, a passage from an unrelated field) unless it would really be worth reading while working on it. Choosing none is fine.
For each item you choose give: its number; a one-line reason (under 20 words) saying how it bears on the project, using only what is shown — no claims of your own; and strength "core" if the project is directly about this, "related" if it is useful context.
Reply with ONLY JSON, using only the numbers shown: {"links":[{"n":3,"reason":"…","strength":"core"}]}`;

function projectBlock(p: Project): string {
  return [`PROJECT: ${p.title}`, p.briefMd.trim() && `Their description: ${p.briefMd.trim().slice(0, 1500)}`, p.summaryMd.trim() && `Summary of their notes about it: ${p.summaryMd.trim().slice(0, 1500)}`].filter(Boolean).join('\n');
}

async function judge(p: Project, shortlist: ShortItem[], turnId: string | null, ai: AiClient): Promise<number> {
  let made = 0;
  for (let i = 0; i < shortlist.length; i += 25) {
    const group = shortlist.slice(i, i + 25);
    const prompt = `${projectBlock(p)}\n\nItems:\n${group.map((it, n) => `${n + 1}. ${it.line}`).join('\n')}\n\nReply with ONLY the JSON.`;
    const answer = await ai.json(prompt, judgeSchema, { model: 'sonnet', system: JUDGE_SYSTEM });
    made += applyProjectLinks(answer, group, p.id, turnId);
  }
  return made;
}

const clip = (s: string, n: number) => s.replace(/\s+/g, ' ').trim().slice(0, n);

/* ---------------- 2 & 3. what the garden notices ---------------- */

export interface LinkDeps { ai?: AiClient; embed?: EntryEmbedder; progress?: (s: string) => void }

/** Above this a newly filed entry is worth asking Claude about for a project. */
export const SCOUT_MIN_SCORE = 0.55;
const SCOUT_MAX = 15;

/** After a filing: does anything it filed or placed belong to one of the active projects? */
export async function scoutTurn(sourceTurnId: string, linkTurnId: string, deps: LinkDeps = {}): Promise<number> {
  const ai = deps.ai ?? claudeClient;
  const embed = deps.embed ?? liveEmbedder;
  const active = projects.activeProjects();
  const entryIds = garden.entriesTouchedBy(sourceTurnId);
  const ownIds = margins.madeByTurn(sourceTurnId).ownEntries;
  if (active.length === 0 || entryIds.length + ownIds.length === 0) return 0;
  await ensureEntryEmbeddings(embed, entryIds);
  const vecs = garden.entryEmbeddings();
  const entries = new Map(garden.listEntries().map((e) => [e.id, e]));
  const own = margins.listOwnEntries().filter((o) => ownIds.includes(o.id));
  const ownVecs = own.length ? await embed.passages(own.map((o) => `${o.title}\n${o.gist}`)) : [];
  const items: CandidateItem[] = [
    ...entryIds.filter((id) => vecs.has(id) && entries.has(id)).map((id) => ({ key: `entry:${id}`, vec: vecs.get(id)!, terms: [...entries.get(id)!.authors, ...entries.get(id)!.concepts] })),
    ...own.map((o, i) => ({ key: `own_entry:${o.id}`, vec: ownVecs[i]! })),
  ];
  let made = 0;
  for (const p of active) {
    deps.progress?.(`Checking what was just filed against “${p.title}”…`);
    const { profile, centre, terms } = await projectSignals(p, embed, vecs, entries);
    const ranked = rankCandidates(items, profile, centre, terms, projects.knownTargets(p.id), SCOUT_MAX, SCOUT_MIN_SCORE);
    if (ranked.length === 0) continue;
    made += await judge(p, ranked.map((r) => shortItem(r.key, entries, own)).filter((x): x is ShortItem => !!x), linkTurnId, ai);
  }
  return made;
}

async function projectSignals(p: Project, embed: EntryEmbedder, vecs: Map<string, Float32Array>, entries: Map<string, ReturnType<typeof garden.listEntries>[number]>) {
  const profile = await profileVector(p, embed);
  const confirmed = projects.linksFor(p.id).filter((l) => l.target === 'entry' && l.status === 'confirmed' && vecs.has(l.targetId));
  const centre = confirmed.length >= 2 ? centroid(confirmed.map((l) => vecs.get(l.targetId)!)) : null;
  const terms = new Set(confirmed.flatMap((l) => { const e = entries.get(l.targetId); return e ? [...e.authors, ...e.concepts].map((t) => t.toLowerCase()) : []; }));
  return { profile, centre, terms };
}

function shortItem(key: string, entries: Map<string, ReturnType<typeof garden.listEntries>[number]>, own: { id: string; title: string; gist: string }[], quoteById?: Map<string, { text: string; author: string | null; work: string | null }>): ShortItem | null {
  const [target, id] = key.split(':') as [LinkTarget, string];
  if (target === 'entry') {
    const e = entries.get(id);
    return e ? { target, id, line: `[entry · ${garden.sectionPath(e.sectionId)}] ${e.title}${e.authors.length ? ` (${e.authors.slice(0, 3).join(', ')})` : ''} — ${clip(e.bodyMd, 260)}` } : null;
  }
  if (target === 'own_entry') {
    const o = own.find((x) => x.id === id);
    return o ? { target, id, line: `[their own idea] ${o.title} — ${clip(o.gist, 200)}` } : null;
  }
  const q = quoteById?.get(id);
  return q ? { target, id, line: `[quotation] “${clip(q.text, 260)}” — ${[q.author, q.work].filter(Boolean).join(', ') || 'unknown'}` } : null;
}

const BACKREAD_ENTRIES = 80;
const BACKREAD_OWN = 20;
const BACKREAD_QUOTES = 30;
/**
 * Below this nothing is put to Claude at all. Without it, each "Read the garden" would dig one shortlist deeper into
 * what is barely related (and a judge asked often enough finds a stretch). With it, and with `project_seen`, repeated
 * reads settle on "nothing new" until the garden or the description changes.
 */
export const BACKREAD_MIN_SCORE = 0.52;

/** Reads the whole garden for one project and suggests what belongs. Each pass sees what the writer has kept since, so it finds more of the web. */
export async function backReadProject(projectId: string, turnId: string, deps: LinkDeps = {}): Promise<{ suggested: number; considered: number }> {
  const ai = deps.ai ?? claudeClient;
  const embed = deps.embed ?? liveEmbedder;
  const p = projects.getProject(projectId);
  if (!p) throw new Error('That project no longer exists.');
  deps.progress?.('Reading the garden…');
  await ensureEntryEmbeddings(embed);
  const vecs = garden.entryEmbeddings();
  const entries = new Map(garden.listEntries().map((e) => [e.id, e]));
  const own = margins.listOwnEntries();
  const ownVecs = own.length ? await embed.passages(own.map((o) => `${o.title}\n${o.gist}`)) : [];
  if (quotes.quoteCount() > 0) await embedAllQuotes(embed, deps.progress);
  const quoteVecs = quotes.quoteEmbeddings();

  const { profile, centre, terms } = await projectSignals(p, embed, vecs, entries);
  // Not what is already linked or dismissed — nor what was judged before against this same description, so asking
  // again cannot wear the answer down. Changing the description (or the garden's summary) opens everything up again.
  const basis = basisOf(p);
  const exclude = new Set([...projects.knownTargets(p.id), ...projects.seenTargets(p.id, basis)]);
  const rankedEntries = rankCandidates([...entries.values()].filter((e) => vecs.has(e.id)).map((e) => ({ key: `entry:${e.id}`, vec: vecs.get(e.id)!, terms: [...e.authors, ...e.concepts] })), profile, centre, terms, exclude, BACKREAD_ENTRIES, BACKREAD_MIN_SCORE);
  const rankedOwn = rankCandidates(own.map((o, i) => ({ key: `own_entry:${o.id}`, vec: ownVecs[i]! })), profile, centre, terms, exclude, BACKREAD_OWN, BACKREAD_MIN_SCORE);
  const rankedQuotes = rankCandidates([...quoteVecs].map(([id, vec]) => ({ key: `quote:${id}`, vec })), profile, centre, terms, exclude, BACKREAD_QUOTES, BACKREAD_MIN_SCORE);
  const quoteById = new Map(quotes.getQuotes(rankedQuotes.map((r) => r.key.slice('quote:'.length))).map((q) => [q.id, q]));

  const shortlist = [...rankedEntries, ...rankedOwn, ...rankedQuotes].map((r) => shortItem(r.key, entries, own, quoteById)).filter((x): x is ShortItem => !!x);
  if (shortlist.length === 0) return { suggested: 0, considered: 0 };
  deps.progress?.(`Asking which of the ${shortlist.length} closest things belong to “${p.title}”…`);
  const suggested = await judge(p, shortlist, turnId, ai);
  projects.markSeen(p.id, shortlist.map((it) => `${it.target}:${it.id}`), basis);
  return { suggested, considered: shortlist.length };
}

/* ---------------- the garden's summary of them "about" writing ---------------- */

const SUMMARY_SYSTEM = `You summarise the writer's own notes ABOUT one of their projects, so a textbook of their mind can recognise what belongs to it. Write 120–220 words of plain prose (no headings): what the project is, the questions it asks, what it is trying to make or find out, and the kinds of knowledge it draws on (fields, thinkers, materials, methods). Use ONLY what their notes say — add nothing from your own knowledge, and do not praise or evaluate the project. Reply with the summary only.`;

export async function summariseAbout(projectId: string, deps: LinkDeps = {}): Promise<string> {
  const ai = deps.ai ?? claudeClient;
  const p = projects.getProject(projectId);
  if (!p) throw new Error('That project no longer exists.');
  const about = projects.sourcesOfProject(projectId, 'about');
  if (about.length === 0) throw new Error('There are no notes about this project to summarise yet.');
  const text = about.map((s) => `=== ${s.title} ===\n${(sources.getSourceText(s.id) ?? '').slice(0, 40_000)}`).join('\n\n').slice(0, 120_000);
  deps.progress?.(`Reading your notes about “${p.title}”…`);
  const summary = (await ai.text(`Project: ${p.title}\n\nHer notes about it:\n${text}`, { model: 'sonnet', system: SUMMARY_SYSTEM })).trim();
  projects.updateProject(projectId, { summaryMd: summary });
  return summary;
}

/* ---------------- as jobs on the shared queue ---------------- */

/** After a filing or placement: inherit (code), then let the garden look for more (Claude) — only if there are active projects. */
export function afterFiling(turnId: string, deps: LinkDeps = {}): void {
  try { inheritFromTurn(turnId); } catch (e) { console.error('[projects inherit]', (e as Error).message); }
  if (projects.activeProjects().length === 0) return;
  const t = startTask('link', 'Looking for project connections', async (progress) => {
    const n = await scoutTurn(turnId, t.turn.id, { ...deps, progress });
    return n ? `Linked ${n} newly filed thing${n === 1 ? '' : 's'} to your projects (marked as the garden's — keep or dismiss them on the project page).` : 'Nothing just filed looked like it belonged to a project.';
  });
}

export function startBackRead(projectId: string, deps: LinkDeps = {}): GardenTurn {
  const p = projects.getProject(projectId);
  if (!p) throw new projects.ProjectError('No such project.');
  const t = startTask('link', `Reading the garden for “${p.title}”`, async (progress) => {
    const r = await backReadProject(projectId, t.turn.id, { ...deps, progress });
    return r.considered === 0 ? 'Nothing new to look at — the garden has already judged everything close to this project against its current description. Add material, or change the description, and it will look again.' : `Looked at the ${r.considered} closest things in the garden and linked ${r.suggested} to “${p.title}”.`;
  });
  return t.turn;
}

/** Summarise them "about" notes, then read the garden with the fuller picture. */
export function startSummary(projectId: string, deps: LinkDeps = {}): GardenTurn {
  const p = projects.getProject(projectId);
  if (!p) throw new projects.ProjectError('No such project.');
  const t = startTask('link', `Summarising your notes about “${p.title}”`, async (progress) => {
    await summariseAbout(projectId, { ...deps, progress });
    const r = await backReadProject(projectId, t.turn.id, { ...deps, progress });
    return `Summarised your notes about “${p.title}”, then read the garden with it and linked ${r.suggested} thing${r.suggested === 1 ? '' : 's'}.`;
  });
  return t.turn;
}
