import { getDb, plain, plainAll, newId, now, tx, packEmbedding, unpackEmbedding, getSetting } from './db.ts';
import { orderAt, wouldCreateCycle } from './lib/tree.ts';
import { matchReference, type SourceRow } from './lib/referenceMatch.ts';
import type { GardenSection as AlexSection, GardenEntry as AlexEntry, GardenReference as AlexReference, GardenTurn as AlexTurn, GardenChange as AlexChange, Garden } from '../shared/types.ts';

/**
 * The garden's store: a tree of sections, entries under them, the turns
 * (pastes, reorganisations) that changed them, and the log of every change.
 *
 * The rules are the map's, for the same reason — the writer never wants to lose
 * anything by accident:
 *  - **Nothing is DELETEd.** Sections and entries are archived (with their
 *    subtree), and an archived thing can be restored.
 *  - **Every write is logged** (`change`, whole-row before/after) under
 *    the turn that made it, so a paste can be undone in one step.
 *  - **Raw pastes are kept verbatim** (`source.text_md`) whatever the
 *    distillation turned out to be.
 *  - **An edit may not silently shrink an entry** (`extendEntry`): merging new
 *    material in must include what was already there.
 */

export class GardenError extends Error {}

export interface ChangeCtx { actor: 'writer' | 'claude'; turnId: string | null }
export const writerCtx = (): ChangeCtx => ({ actor: 'writer', turnId: null });

const db = () => getDb();

/* ------------------------------------------------------------------ *
 * Rows
 * ------------------------------------------------------------------ */

interface SectionRow {
  id: string; parent_id: string | null; title: string; intro_md: string; sort_order: number;
  created_at: string; updated_at: string; archived_at: string | null;
}
const toSection = (r: SectionRow): AlexSection => ({ id: r.id, parentId: r.parent_id, title: r.title, introMd: r.intro_md, sortOrder: r.sort_order, archivedAt: r.archived_at });

interface EntryRow {
  id: string; section_id: string; title: string; body_md: string; authors_json: string; concepts_json: string; references_json: string;
  turn_ids_json: string; era_start: number | null; era_end: number | null; era_label: string | null; timeless: number;
  sort_order: number; created_at: string; updated_at: string; archived_at: string | null;
}
const parse = <T>(s: string, fallback: T): T => { try { return JSON.parse(s) as T; } catch { return fallback; } };
const toEntry = (r: EntryRow): AlexEntry => ({
  id: r.id, sectionId: r.section_id, title: r.title, bodyMd: r.body_md,
  authors: parse<string[]>(r.authors_json, []), concepts: parse<string[]>(r.concepts_json, []), references: parse<AlexReference[]>(r.references_json, []),
  turnIds: parse<string[]>(r.turn_ids_json, []), eraStart: r.era_start, eraEnd: r.era_end, eraLabel: r.era_label, timeless: !!r.timeless, sortOrder: r.sort_order, createdAt: r.created_at, updatedAt: r.updated_at, archivedAt: r.archived_at,
});

interface TurnRow {
  id: string; kind: AlexTurn['kind']; source_id: string | null; source_label: string | null; import_id: string | null; status: 'running' | 'done' | 'error';
  progress: string | null; reply_md: string | null; error: string | null; created_at: string; finished_at: string | null;
}
const toTurn = (r: TurnRow): AlexTurn => ({
  id: r.id, kind: r.kind, sourceId: r.source_id, sourceLabel: r.source_label, importId: r.import_id, status: r.status, progress: r.progress, replyMd: r.reply_md,
  error: r.error, createdAt: r.created_at, finishedAt: r.finished_at,
});
const TURN_COLUMNS = 'id, kind, source_id, source_label, import_id, status, progress, reply_md, error, created_at, finished_at';

function sectionRow(id: string): SectionRow | undefined { const r = db().prepare('SELECT * FROM section WHERE id = ?').get(id); return r ? plain<SectionRow>(r) : undefined; }
function entryRow(id: string): EntryRow | undefined { const r = db().prepare('SELECT * FROM entry WHERE id = ?').get(id); return r ? plain<EntryRow>(r) : undefined; }

export const getSection = (id: string): AlexSection | null => { const r = sectionRow(id); return r ? toSection(r) : null; };
export const getEntry = (id: string): AlexEntry | null => { const r = entryRow(id); return r ? toEntry(r) : null; };

/** Accepts a full id or any unambiguous prefix of 6+ characters (the librarian is shown short ids). */
function resolve<T>(table: 'section' | 'entry', ref: string, get: (id: string) => T | null, label: string): T {
  const clean = ref.trim().replace(/^\[|\]$/g, '');
  const exact = get(clean);
  if (exact) return exact;
  if (clean.length >= 6) {
    const rows = db().prepare(`SELECT id FROM ${table} WHERE id LIKE ? LIMIT 3`).all(`${clean}%`) as { id: string }[];
    if (rows.length === 1) return get(rows[0]!.id)!;
    if (rows.length > 1) throw new GardenError(`"${clean}" matches more than one ${label} — use more of the id.`);
  }
  throw new GardenError(`No ${label} with id "${clean}". read_contents shows the ids that exist.`);
}
export const resolveSection = (ref: string) => resolve('section', ref, getSection, 'section');
export const resolveEntry = (ref: string) => resolve('entry', ref, getEntry, 'entry');

const clip = (s: string, n = 60) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const q = (s: string) => `"${clip(s)}"`;

/* ------------------------------------------------------------------ *
 * The change log
 * ------------------------------------------------------------------ */

function logChange(ctx: ChangeCtx, op: AlexChange['op'], entity: 'section' | 'entry', entityId: string, summary: string, before: unknown, after: unknown): void {
  db().prepare(
    `INSERT INTO change (id,turn_id,actor,op,entity,entity_id,summary,before_json,after_json,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)`,
  ).run(newId(), ctx.turnId, ctx.actor, op, entity, entityId, summary, before ? JSON.stringify(before) : null, after ? JSON.stringify(after) : null, now());
}

interface ChangeRow { id: string; turn_id: string | null; actor: 'writer' | 'claude'; op: AlexChange['op']; entity: 'section' | 'entry'; entity_id: string; summary: string; created_at: string; undone_at: string | null }
const toChange = (r: ChangeRow): AlexChange => ({ id: r.id, turnId: r.turn_id, actor: r.actor, op: r.op, entity: r.entity, entityId: r.entity_id, summary: r.summary, createdAt: r.created_at, undoneAt: r.undone_at });

export function listChanges(turnId: string): AlexChange[] {
  return plainAll<ChangeRow>(db().prepare('SELECT * FROM change WHERE turn_id = ? ORDER BY rowid').all(turnId)).map(toChange);
}

/** Every entry that changed under these turns — the ones to (re-)embed afterwards. */
export function entriesTouchedBy(turnId: string): string[] {
  return [...new Set(listChanges(turnId).filter((c) => c.entity === 'entry').map((c) => c.entityId))];
}

/* ------------------------------------------------------------------ *
 * Reading
 * ------------------------------------------------------------------ */

export function listSections(includeArchived = false): AlexSection[] {
  return plainAll<SectionRow>(db().prepare(`SELECT * FROM section ${includeArchived ? '' : 'WHERE archived_at IS NULL'} ORDER BY sort_order, created_at`).all()).map(toSection);
}
export function listEntries(includeArchived = false): AlexEntry[] {
  return plainAll<EntryRow>(db().prepare(`SELECT * FROM entry ${includeArchived ? '' : 'WHERE archived_at IS NULL'} ORDER BY sort_order, created_at`).all()).map(toEntry);
}

export const DEFAULT_BUDGET = 120_000;
export const getBudget = (): number => { const v = Number(getSetting('budget')); return Number.isFinite(v) && v >= 5_000 ? v : DEFAULT_BUDGET; };

export const wordCount = (text: string): number => (text.trim() ? text.trim().split(/\s+/).length : 0);
/** Words in the live textbook (entry bodies). */
export function totalWords(entries = listEntries()): number { return entries.reduce((n, e) => n + wordCount(e.bodyMd), 0); }

/** The textbook without the project layer (the route adds `projectsByEntry`, so this store never depends on projects). */
export function getTextbook(turnLimit = 40): Omit<Garden, 'projectsByEntry'> {
  const entries = listEntries();
  return { sections: listSections(), entries, turns: listTurns(turnLimit), words: totalWords(entries), budget: getBudget(), zoteroLoaded: libraryRows().length > 0 };
}

/** "Pastoral poetry › Clare" for a section. */
export function sectionPath(sectionId: string, sections = listSections(true)): string {
  const byId = new Map(sections.map((s) => [s.id, s]));
  const parts: string[] = [];
  for (let cur = byId.get(sectionId), guard = 0; cur && guard < 50; cur = cur.parentId ? byId.get(cur.parentId) : undefined, guard += 1) parts.unshift(cur.title);
  return parts.join(' › ');
}

/**
 * The textbook's contents as an indented outline with short ids — what the
 * librarian is shown on every turn. Titles and authors only (no bodies): it
 * reads a section or searches when it needs the text.
 */
export function contentsText(): string {
  const sections = listSections();
  const entries = listEntries();
  if (sections.length === 0) return '(The textbook is empty — there are no sections yet.)';
  const kids = new Map<string | null, AlexSection[]>();
  for (const s of sections) kids.set(s.parentId, [...(kids.get(s.parentId) ?? []), s]);
  const lines: string[] = [];
  const walk = (s: AlexSection, depth: number) => {
    const here = entries.filter((e) => e.sectionId === s.id);
    lines.push(`${'  '.repeat(depth)}## [${s.id.slice(0, 8)}] ${s.title}${s.introMd.trim() ? ` — ${clip(s.introMd.trim().replace(/\s+/g, ' '), 90)}` : ''}`);
    for (const e of here) lines.push(`${'  '.repeat(depth + 1)}- [${e.id.slice(0, 8)}] ${e.title}${e.authors.length ? ` (${e.authors.join(', ')})` : ''} · ${wordCount(e.bodyMd)}w`);
    for (const c of kids.get(s.id) ?? []) walk(c, depth + 1);
  };
  for (const root of kids.get(null) ?? []) walk(root, 0);
  lines.push('', `Textbook size: ${totalWords(entries).toLocaleString('en-GB')} of ${getBudget().toLocaleString('en-GB')} words.`);
  return lines.join('\n');
}

/* ------------------------------------------------------------------ *
 * References — stored as the source gave them (the garden has no library to verify against)
 * ------------------------------------------------------------------ */

export interface ReferenceInput { text?: string; author?: string | null; title?: string | null; year?: string | null }

function libraryRows(): SourceRow[] {
  return (db().prepare('SELECT citekey, title, creators_summary, year FROM source_item').all() as { citekey: string; title: string; creators_summary: string; year: string | null }[])
    .map((r) => ({ citekey: r.citekey, title: r.title, creators: r.creators_summary, year: r.year }));
}

/** Each reference the librarian reported is matched against the Zotero mirror by code — AI text invents sources, so it is never taken on the model's word. */
function toReferences(inputs: ReferenceInput[]): AlexReference[] {
  const library = libraryRows();
  const out: AlexReference[] = [];
  for (const i of inputs) {
    const author = i.author?.trim() || null;
    const title = i.title?.trim() || null;
    const year = i.year?.trim() || null;
    const text = i.text?.trim() || [author, title && `“${title}”`, year && `(${year})`].filter(Boolean).join(', ');
    if (text) out.push({ text, author, title, year, citekey: matchReference({ author, title, year }, library)?.citekey ?? null });
  }
  return out;
}

/**
 * After a Zotero sync: re-check every entry's references against the library. The citekey is verification state derived from the
 * library, not part of what an entry says, so this updates it in place without a change-log row (and an undo never touches it).
 */
export function reverifyReferences(): { checked: number; verified: number } {
  const library = libraryRows();
  let checked = 0; let verified = 0;
  tx(() => {
    for (const e of listEntries(true)) {
      if (e.references.length === 0) continue;
      const refs = e.references.map((r) => ({ ...r, citekey: matchReference({ author: r.author, title: r.title, year: r.year }, library)?.citekey ?? null }));
      db().prepare('UPDATE entry SET references_json = ? WHERE id = ?').run(JSON.stringify(refs), e.id);
      checked += refs.length; verified += refs.filter((r) => r.citekey).length;
    }
  });
  return { checked, verified };
}

function mergeReferences(existing: AlexReference[], added: AlexReference[]): AlexReference[] {
  const key = (r: AlexReference) => `${(r.author ?? '').toLowerCase()}|${(r.title ?? r.text).toLowerCase()}`;
  const seen = new Set(existing.map(key));
  return [...existing, ...added.filter((r) => { const k = key(r); if (seen.has(k)) return false; seen.add(k); return true; })];
}

const union = (a: string[], b: string[]): string[] => {
  const seen = new Set(a.map((x) => x.toLowerCase()));
  return [...a, ...b.map((x) => x.trim()).filter((x) => x && !seen.has(x.toLowerCase()) && seen.add(x.toLowerCase()))];
};

/* ------------------------------------------------------------------ *
 * Sections
 * ------------------------------------------------------------------ */

function siblingSections(parentId: string | null, exceptId?: string): AlexSection[] {
  return listSections().filter((s) => s.parentId === parentId && s.id !== exceptId);
}

export function createSection(input: { parentId: string | null; title: string; introMd?: string; index?: number }, ctx: ChangeCtx): AlexSection {
  return tx(() => {
    const title = input.title.trim();
    if (!title) throw new GardenError('A section needs a title.');
    const parent = input.parentId ? sectionRow(input.parentId) : null;
    if (input.parentId && (!parent || parent.archived_at)) throw new GardenError('The parent section does not exist (or is archived).');
    const dupe = siblingSections(input.parentId).find((s) => s.title.toLowerCase() === title.toLowerCase());
    if (dupe) throw new GardenError(`There is already a section called "${dupe.title}" here (id ${dupe.id.slice(0, 8)}) — file into that one, or choose a different title.`);
    const id = newId();
    const t = now();
    db().prepare('INSERT INTO section (id,parent_id,title,intro_md,sort_order,created_at,updated_at) VALUES (?,?,?,?,?,?,?)')
      .run(id, input.parentId, title, input.introMd ?? '', orderAt(siblingSections(input.parentId), input.index), t, t);
    const section = toSection(sectionRow(id)!);
    logChange(ctx, 'create', 'section', id, `Added the section ${q(title)}${parent ? ` under ${q(parent.title)}` : ''}`, null, section);
    return section;
  });
}

export function updateSection(id: string, patch: { title?: string; introMd?: string }, ctx: ChangeCtx): AlexSection {
  return tx(() => {
    const before = sectionRow(id);
    if (!before) throw new GardenError('No such section.');
    if (before.archived_at) throw new GardenError('That section is archived — restore it first.');
    const title = patch.title?.trim() ?? before.title;
    const intro = patch.introMd ?? before.intro_md;
    if (!title) throw new GardenError('A section needs a title.');
    if (title === before.title && intro === before.intro_md) return toSection(before);
    db().prepare('UPDATE section SET title=?, intro_md=?, updated_at=? WHERE id=?').run(title, intro, now(), id);
    const what = [title !== before.title && `renamed ${q(before.title)} to ${q(title)}`, intro !== before.intro_md && `rewrote the introduction of ${q(title)}`].filter(Boolean).join('; ');
    logChange(ctx, 'update', 'section', id, what.replace(/^./, (c) => c.toUpperCase()), toSection(before), toSection(sectionRow(id)!));
    return toSection(sectionRow(id)!);
  });
}

export function moveSection(id: string, newParentId: string | null, index: number | undefined, ctx: ChangeCtx): AlexSection {
  return tx(() => {
    const before = sectionRow(id);
    if (!before) throw new GardenError('No such section.');
    if (before.archived_at) throw new GardenError('That section is archived — restore it first.');
    const parent = newParentId ? sectionRow(newParentId) : null;
    if (newParentId && (!parent || parent.archived_at)) throw new GardenError('The new parent does not exist (or is archived).');
    const parents = new Map((db().prepare('SELECT id, parent_id FROM section').all() as { id: string; parent_id: string | null }[]).map((r) => [r.id, r.parent_id]));
    if (newParentId && wouldCreateCycle(parents, id, newParentId)) throw new GardenError(`That would put ${q(before.title)} underneath itself.`);
    const order = orderAt(siblingSections(newParentId, id), index);
    if (before.parent_id === newParentId && before.sort_order === order) return toSection(before);
    db().prepare('UPDATE section SET parent_id=?, sort_order=?, updated_at=? WHERE id=?').run(newParentId, order, now(), id);
    logChange(ctx, 'move', 'section', id,
      before.parent_id === newParentId ? `Reordered ${q(before.title)}` : `Moved the section ${q(before.title)} ${parent ? `under ${q(parent.title)}` : 'to the top level'}`,
      toSection(before), toSection(sectionRow(id)!));
    return toSection(sectionRow(id)!);
  });
}

/** Archives a section with its sub-sections and every entry in them — each logged, none deleted. */
export function archiveSection(id: string, ctx: ChangeCtx): void {
  tx(() => {
    const top = sectionRow(id);
    if (!top) throw new GardenError('No such section.');
    if (top.archived_at) return;
    const all = listSections();
    const ids = new Set([id]);
    for (let grew = true; grew;) { grew = false; for (const s of all) if (s.parentId && ids.has(s.parentId) && !ids.has(s.id)) { ids.add(s.id); grew = true; } }
    const t = now();
    for (const sid of ids) {
      const before = toSection(sectionRow(sid)!);
      db().prepare('UPDATE section SET archived_at=?, updated_at=? WHERE id=?').run(t, t, sid);
      logChange(ctx, 'archive', 'section', sid, sid === id ? `Archived the section ${q(before.title)}${ids.size > 1 ? ` and ${ids.size - 1} sub-section${ids.size === 2 ? '' : 's'}` : ''}` : `Archived the section ${q(before.title)}`, before, toSection(sectionRow(sid)!));
      for (const e of listEntries().filter((x) => x.sectionId === sid)) {
        db().prepare('UPDATE entry SET archived_at=?, updated_at=? WHERE id=?').run(t, t, e.id);
        logChange(ctx, 'archive', 'entry', e.id, `Archived the entry ${q(e.title)}`, e, toEntry(entryRow(e.id)!));
      }
    }
  });
}

export function restoreSection(id: string, ctx: ChangeCtx): void {
  tx(() => {
    const top = sectionRow(id);
    if (!top) throw new GardenError('No such section.');
    if (!top.archived_at) return;
    const all = listSections(true);
    const ids = new Set([id]);
    for (let grew = true; grew;) { grew = false; for (const s of all) if (s.parentId && ids.has(s.parentId) && !ids.has(s.id) && s.archivedAt) { ids.add(s.id); grew = true; } }
    // Restored into a live parent (or the top level if its parent is itself archived).
    const parent = top.parent_id ? sectionRow(top.parent_id) : null;
    const t = now();
    for (const sid of ids) {
      const before = toSection(sectionRow(sid)!);
      db().prepare('UPDATE section SET archived_at=NULL, parent_id=?, updated_at=? WHERE id=?')
        .run(sid === id && parent?.archived_at ? null : before.parentId, t, sid);
      logChange(ctx, 'restore', 'section', sid, `Restored the section ${q(before.title)}`, before, toSection(sectionRow(sid)!));
      for (const e of plainAll<EntryRow>(db().prepare('SELECT * FROM entry WHERE section_id = ? AND archived_at IS NOT NULL').all(sid)).map(toEntry)) {
        db().prepare('UPDATE entry SET archived_at=NULL, updated_at=? WHERE id=?').run(t, e.id);
        logChange(ctx, 'restore', 'entry', e.id, `Restored the entry ${q(e.title)}`, e, toEntry(entryRow(e.id)!));
      }
    }
  });
}

/* ------------------------------------------------------------------ *
 * Entries
 * ------------------------------------------------------------------ */

export interface NewEntry {
  sectionId: string;
  title: string;
  bodyMd: string;
  authors?: string[];
  concepts?: string[];
  references?: ReferenceInput[];
  era?: Era;
  index?: number;
}

/** When the idea happened — years (negative = BCE), a label, or `timeless`. */
export interface Era { start?: number | null; end?: number | null; label?: string | null; timeless?: boolean }
const eraCols = (e: Era | undefined) => [e?.start ?? null, e?.end ?? e?.start ?? null, e?.label?.trim() || null, e?.timeless ? 1 : 0] as const;

export function createEntry(input: NewEntry, ctx: ChangeCtx): AlexEntry {
  return tx(() => {
    const title = input.title.trim();
    if (!title) throw new GardenError('An entry needs a title.');
    if (!input.bodyMd.trim()) throw new GardenError('An entry needs some text.');
    const section = sectionRow(input.sectionId);
    if (!section || section.archived_at) throw new GardenError('That section does not exist (or is archived).');
    const siblings = listEntries().filter((e) => e.sectionId === input.sectionId);
    const id = newId();
    const t = now();
    db().prepare(
      `INSERT INTO entry (id,section_id,title,body_md,authors_json,concepts_json,references_json,turn_ids_json,era_start,era_end,era_label,timeless,sort_order,created_at,updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    ).run(
      id, input.sectionId, title, input.bodyMd.trim(), JSON.stringify(union([], input.authors ?? [])), JSON.stringify(union([], input.concepts ?? [])),
      JSON.stringify(toReferences(input.references ?? [])), JSON.stringify(ctx.turnId ? [ctx.turnId] : []), ...eraCols(input.era), orderAt(siblings, input.index), t, t,
    );
    const entry = toEntry(entryRow(id)!);
    logChange(ctx, 'create', 'entry', id, `Added the entry ${q(title)} to ${q(section.title)}`, null, entry);
    return entry;
  });
}

export interface EntryPatch {
  title?: string;
  bodyMd?: string;
  authors?: string[];
  concepts?: string[];
  /** References to *add* (existing ones are kept). */
  addReferences?: ReferenceInput[];
  /** Set when the idea's date is learned or corrected. */
  era?: Era;
  /** Refuse an edit that cuts the text by more than 40% unless this is set — the writer's own edits and a condensing pass set it; an ordinary filing turn never does. */
  allowShrink?: boolean;
}

/** An entry shrinking by more than this fraction is almost always material being dropped by a careless merge. */
export const SHRINK_LIMIT = 0.6;

export function updateEntry(id: string, patch: EntryPatch, ctx: ChangeCtx): AlexEntry {
  return tx(() => {
    const before = entryRow(id);
    if (!before) throw new GardenError('No such entry.');
    if (before.archived_at) throw new GardenError('That entry is archived — restore it first.');
    const cur = toEntry(before);
    const title = patch.title?.trim() ?? cur.title;
    const body = patch.bodyMd?.trim() ?? cur.bodyMd;
    if (!title) throw new GardenError('An entry needs a title.');
    if (!body) throw new GardenError('An entry needs some text.');
    if (!patch.allowShrink && cur.bodyMd.length > 240 && body.length < cur.bodyMd.length * SHRINK_LIMIT) {
      throw new GardenError(`That would cut this entry from ${cur.bodyMd.length} to ${body.length} characters — you may be dropping material. When merging new text into an entry, include everything already there (read_entry first). Nothing was changed.`);
    }
    const authors = patch.authors ? union(cur.authors, patch.authors) : cur.authors;
    const concepts = patch.concepts ? union(cur.concepts, patch.concepts) : cur.concepts;
    const references = patch.addReferences ? mergeReferences(cur.references, toReferences(patch.addReferences)) : cur.references;
    const turnIds = ctx.turnId && !cur.turnIds.includes(ctx.turnId) ? [...cur.turnIds, ctx.turnId] : cur.turnIds;

    const era = patch.era ? { start: patch.era.start ?? cur.eraStart, end: patch.era.end ?? patch.era.start ?? cur.eraEnd, label: patch.era.label ?? cur.eraLabel, timeless: patch.era.timeless ?? cur.timeless } : null;
    const eraChanged = !!era && (era.start !== cur.eraStart || era.end !== cur.eraEnd || era.label !== cur.eraLabel || era.timeless !== cur.timeless);
    const unchanged = !eraChanged && title === cur.title && body === cur.bodyMd && authors.length === cur.authors.length && concepts.length === cur.concepts.length
      && references.length === cur.references.length && turnIds.length === cur.turnIds.length;
    if (unchanged) return cur;

    db().prepare('UPDATE entry SET title=?, body_md=?, authors_json=?, concepts_json=?, references_json=?, turn_ids_json=?, era_start=?, era_end=?, era_label=?, timeless=?, updated_at=? WHERE id=?')
      .run(title, body, JSON.stringify(authors), JSON.stringify(concepts), JSON.stringify(references), JSON.stringify(turnIds),
        ...(era ? [era.start ?? null, era.end ?? null, era.label?.trim() || null, era.timeless ? 1 : 0] : [cur.eraStart, cur.eraEnd, cur.eraLabel, cur.timeless ? 1 : 0]), now(), id);
    const what = [
      title !== cur.title && `renamed ${q(cur.title)} to ${q(title)}`,
      body !== cur.bodyMd && `${body.length > cur.bodyMd.length ? 'extended' : 'rewrote'} ${q(title)}`,
      (authors.length !== cur.authors.length || concepts.length !== cur.concepts.length || references.length !== cur.references.length) && `updated the authors, concepts or references of ${q(title)}`,
      eraChanged && `dated ${q(title)}`,
    ].filter(Boolean).join('; ') || `Linked ${q(title)} to this paste`;
    logChange(ctx, 'update', 'entry', id, what.replace(/^./, (c) => c.toUpperCase()), cur, toEntry(entryRow(id)!));
    return toEntry(entryRow(id)!);
  });
}

export function moveEntry(id: string, sectionId: string, index: number | undefined, ctx: ChangeCtx): AlexEntry {
  return tx(() => {
    const before = entryRow(id);
    if (!before) throw new GardenError('No such entry.');
    if (before.archived_at) throw new GardenError('That entry is archived — restore it first.');
    const section = sectionRow(sectionId);
    if (!section || section.archived_at) throw new GardenError('That section does not exist (or is archived).');
    const siblings = listEntries().filter((e) => e.sectionId === sectionId && e.id !== id);
    const order = orderAt(siblings, index);
    if (before.section_id === sectionId && before.sort_order === order) return toEntry(before);
    db().prepare('UPDATE entry SET section_id=?, sort_order=?, updated_at=? WHERE id=?').run(sectionId, order, now(), id);
    logChange(ctx, 'move', 'entry', id, before.section_id === sectionId ? `Reordered ${q(before.title)}` : `Moved the entry ${q(before.title)} to ${q(section.title)}`, toEntry(before), toEntry(entryRow(id)!));
    return toEntry(entryRow(id)!);
  });
}

export function archiveEntry(id: string, ctx: ChangeCtx): void {
  tx(() => {
    const before = entryRow(id);
    if (!before) throw new GardenError('No such entry.');
    if (before.archived_at) return;
    db().prepare('UPDATE entry SET archived_at=?, updated_at=? WHERE id=?').run(now(), now(), id);
    logChange(ctx, 'archive', 'entry', id, `Archived the entry ${q(before.title)}`, toEntry(before), toEntry(entryRow(id)!));
  });
}

export function restoreEntry(id: string, ctx: ChangeCtx): void {
  tx(() => {
    const before = entryRow(id);
    if (!before) throw new GardenError('No such entry.');
    if (!before.archived_at) return;
    const section = sectionRow(before.section_id);
    if (section?.archived_at) throw new GardenError('Its section is archived — restore the section instead.');
    db().prepare('UPDATE entry SET archived_at=NULL, updated_at=? WHERE id=?').run(now(), id);
    logChange(ctx, 'restore', 'entry', id, `Restored the entry ${q(before.title)}`, toEntry(before), toEntry(entryRow(id)!));
  });
}

export const listArchivedEntries = (): AlexEntry[] => listEntries(true).filter((e) => e.archivedAt);
export const listArchivedSections = (): AlexSection[] => listSections(true).filter((s) => s.archivedAt);

/* ------------------------------------------------------------------ *
 * Embeddings (entries only; derived)
 * ------------------------------------------------------------------ */

export const entryEmbeddingText = (e: Pick<AlexEntry, 'title' | 'bodyMd' | 'authors'>): string => [e.title, e.authors.join(', '), e.bodyMd].filter(Boolean).join('\n');

export function upsertEntryEmbedding(entryId: string, vector: Float32Array, model: string): void {
  db().prepare('INSERT INTO entry_embedding (entry_id, vec, model) VALUES (?,?,?) ON CONFLICT(entry_id) DO UPDATE SET vec = excluded.vec, model = excluded.model')
    .run(entryId, packEmbedding(vector), model);
}

export function clearEntryEmbedding(entryId: string): void {
  db().prepare('DELETE FROM entry_embedding WHERE entry_id = ?').run(entryId);
}

export function entryEmbeddings(): Map<string, Float32Array> {
  const rows = db().prepare('SELECT e.entry_id, e.vec FROM entry_embedding e JOIN entry x ON x.id = e.entry_id WHERE x.archived_at IS NULL').all() as { entry_id: string; vec: Uint8Array }[];
  return new Map(rows.map((r) => [r.entry_id, unpackEmbedding(r.vec)]));
}

/* ------------------------------------------------------------------ *
 * Turns (pastes, reorganisations, condensing passes)
 * ------------------------------------------------------------------ */

export function createTurn(input: { kind: AlexTurn['kind']; sourceId?: string | null; sourceLabel?: string | null; importId?: string | null }): AlexTurn {
  const id = newId();
  db().prepare("INSERT INTO turn (id, kind, source_id, source_label, import_id, status, progress, created_at) VALUES (?,?,?,?,?,'running','Queued…',?)")
    .run(id, input.kind, input.sourceId ?? null, input.sourceLabel?.trim() || null, input.importId ?? null, now());
  return getTurn(id)!;
}

export function getTurn(id: string): AlexTurn | null {
  const r = db().prepare(`SELECT ${TURN_COLUMNS} FROM turn WHERE id = ?`).get(id);
  return r ? toTurn(plain<TurnRow>(r)) : null;
}

export function listTurns(limit = 40): AlexTurn[] {
  return plainAll<TurnRow>(db().prepare(`SELECT ${TURN_COLUMNS} FROM turn ORDER BY created_at DESC LIMIT ?`).all(limit)).map(toTurn);
}

export const setTurnProgress = (id: string, progress: string): void => { db().prepare("UPDATE turn SET progress = ? WHERE id = ? AND status = 'running'").run(progress, id); };
export const finishTurn = (id: string, replyMd: string): void => { db().prepare("UPDATE turn SET status='done', progress=NULL, reply_md=?, finished_at=? WHERE id=?").run(replyMd, now(), id); };
export const failTurn = (id: string, error: string): void => { db().prepare("UPDATE turn SET status='error', progress=NULL, error=?, finished_at=? WHERE id=?").run(error, now(), id); };

export function interruptRunningTurns(): number {
  const r = db().prepare("UPDATE turn SET status='error', progress=NULL, error='Interrupted — the app restarted while this was running. Anything filed before then is kept and can be undone.', finished_at=? WHERE status='running'").run(now());
  return Number(r.changes);
}

/* ------------------------------------------------------------------ *
 * Undoing a turn
 * ------------------------------------------------------------------ */

interface RawChange { rowid: number; entity: 'section' | 'entry'; entity_id: string; before_json: string | null; summary: string; undone_at: string | null }

/**
 * Reverses every not-yet-undone change a turn made, latest first, by putting
 * each row back to its "before" state — or archiving what the turn created,
 * never deleting it. Refuses if anything *later* touched the same things
 * (restoring a before-state would silently overwrite that newer work). The undo
 * is itself logged as the writer's own turn, so the record stays complete.
 */
export function undoTurn(turnId: string): { undoTurnId: string; changes: AlexChange[] } {
  return tx(() => {
    const rows = plainAll<RawChange>(db().prepare('SELECT rowid, entity, entity_id, before_json, summary, undone_at FROM change WHERE turn_id = ? ORDER BY rowid DESC').all(turnId)).filter((r) => !r.undone_at);
    if (rows.length === 0) throw new GardenError('Nothing in that turn left to undo.');
    const newest = Math.max(...rows.map((r) => r.rowid));
    for (const entityId of new Set(rows.map((r) => r.entity_id))) {
      const later = db().prepare('SELECT 1 FROM change WHERE entity_id = ? AND rowid > ? AND undone_at IS NULL AND turn_id IS NOT ? LIMIT 1').get(entityId, newest, turnId);
      if (later) throw new GardenError('Something changed afterwards that this turn also touched. Undo the later change first.');
    }
    const undoId = `undo-${newId()}`;
    const ctx: ChangeCtx = { actor: 'writer', turnId: undoId };
    for (const row of rows) revert(row, ctx);
    db().prepare('UPDATE change SET undone_at = ? WHERE turn_id = ? AND undone_at IS NULL').run(now(), turnId);
    return { undoTurnId: undoId, changes: listChanges(undoId) };
  });
}

function revert(row: RawChange, ctx: ChangeCtx): void {
  const before = row.before_json ? (JSON.parse(row.before_json) as Record<string, unknown>) : null;
  const t = now();
  if (row.entity === 'section') {
    const cur = sectionRow(row.entity_id);
    if (!cur) return;
    if (before === null) {
      if (!cur.archived_at) { db().prepare('UPDATE section SET archived_at=?, updated_at=? WHERE id=?').run(t, t, cur.id); logChange(ctx, 'archive', 'section', cur.id, `Undid: archived the section ${q(cur.title)}`, toSection(cur), toSection(sectionRow(cur.id)!)); }
      return;
    }
    const b = before as unknown as AlexSection;
    db().prepare('UPDATE section SET parent_id=?, title=?, intro_md=?, sort_order=?, archived_at=?, updated_at=? WHERE id=?').run(b.parentId, b.title, b.introMd, b.sortOrder, b.archivedAt, t, cur.id);
    logChange(ctx, 'update', 'section', cur.id, `Undid: ${row.summary}`, toSection(cur), toSection(sectionRow(cur.id)!));
  } else {
    const cur = entryRow(row.entity_id);
    if (!cur) return;
    if (before === null) {
      if (!cur.archived_at) { db().prepare('UPDATE entry SET archived_at=?, updated_at=? WHERE id=?').run(t, t, cur.id); logChange(ctx, 'archive', 'entry', cur.id, `Undid: archived the entry ${q(cur.title)}`, toEntry(cur), toEntry(entryRow(cur.id)!)); }
      return;
    }
    const b = before as unknown as AlexEntry;
    db().prepare('UPDATE entry SET section_id=?, title=?, body_md=?, authors_json=?, concepts_json=?, references_json=?, turn_ids_json=?, era_start=?, era_end=?, era_label=?, timeless=?, sort_order=?, archived_at=?, updated_at=? WHERE id=?')
      .run(b.sectionId, b.title, b.bodyMd, JSON.stringify(b.authors), JSON.stringify(b.concepts), JSON.stringify(b.references), JSON.stringify(b.turnIds), b.eraStart, b.eraEnd, b.eraLabel, b.timeless ? 1 : 0, b.sortOrder, b.archivedAt, t, cur.id);
    logChange(ctx, 'update', 'entry', cur.id, `Undid: ${row.summary}`, toEntry(cur), toEntry(entryRow(cur.id)!));
  }
}


