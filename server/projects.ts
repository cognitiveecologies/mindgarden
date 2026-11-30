import { getDb, plain, plainAll, newId, now } from './db.ts';
import * as garden from './garden.ts';
import * as sources from './sources.ts';
import * as imports from './imports.ts';
import type { GardenEntry, LinkOrigin, LinkStatus, LinkTarget, Project, ProjectLink, ProjectRole, ProjectStatus, ProjectSummary, ProjectTag, TaggedSource } from '../shared/types.ts';

/**
 * The writer's projects — a *layer* over the one textbook, never a separate pile. An
 * entry about Clare stays in Philosophy › Pastoral poetry; a project only
 * holds links to it. Three things make links:
 *  - the writer (by hand, or by tagging material on the way in);
 *  - inheritance, by code: whatever is filed from a tagged source is linked to its projects;
 *  - the garden itself (`lib/projectLinker.ts`), which only ever *suggests*, by pointing at numbered items.
 *
 * Same rules as everything else: nothing is deleted. A project is archived; a tag
 * is archived; a link the writer turns down is kept as `dismissed`, which is how the
 * garden knows never to suggest it again. A linking turn is undone by archiving
 * the links it made (as `margins.undoPlacementTurn` does for the margin).
 */

export class ProjectError extends Error {}

const db = () => getDb();

/* ---------------- projects ---------------- */

interface ProjectRow { id: string; title: string; brief_md: string; summary_md: string; status: ProjectStatus; created_at: string; updated_at: string; archived_at: string | null }
const toProject = (r: ProjectRow): Project => ({ id: r.id, title: r.title, briefMd: r.brief_md, summaryMd: r.summary_md, status: r.status, createdAt: r.created_at, updatedAt: r.updated_at, archivedAt: r.archived_at });

export function getProject(id: string): Project | null {
  const r = db().prepare('SELECT * FROM project WHERE id = ?').get(id);
  return r ? toProject(plain<ProjectRow>(r)) : null;
}

export function listProjects(includeArchived = false): Project[] {
  return plainAll<ProjectRow>(db().prepare(`SELECT * FROM project ${includeArchived ? '' : 'WHERE archived_at IS NULL'} ORDER BY sort_order, created_at`).all()).map(toProject);
}
export const activeProjects = (): Project[] => listProjects().filter((p) => p.status === 'active');

export function createProject(input: { title: string; briefMd?: string }): Project {
  const title = input.title.trim();
  if (!title) throw new ProjectError('A project needs a name.');
  if (listProjects().some((p) => p.title.toLowerCase() === title.toLowerCase())) throw new ProjectError(`There is already a project called “${title}”.`);
  const id = newId(); const t = now();
  const order = (db().prepare('SELECT COALESCE(MAX(sort_order), 0) + 1 AS n FROM project').get() as { n: number }).n;
  db().prepare('INSERT INTO project (id, title, brief_md, sort_order, created_at, updated_at) VALUES (?,?,?,?,?,?)').run(id, title, input.briefMd?.trim() ?? '', order, t, t);
  return getProject(id)!;
}

export function updateProject(id: string, patch: { title?: string; briefMd?: string; summaryMd?: string; status?: ProjectStatus }): Project {
  const cur = getProject(id);
  if (!cur) throw new ProjectError('No such project.');
  const title = patch.title?.trim() ?? cur.title;
  if (!title) throw new ProjectError('A project needs a name.');
  db().prepare('UPDATE project SET title=?, brief_md=?, summary_md=?, status=?, updated_at=? WHERE id=?')
    .run(title, patch.briefMd ?? cur.briefMd, patch.summaryMd ?? cur.summaryMd, patch.status ?? cur.status, now(), id);
  return getProject(id)!;
}

export const archiveProject = (id: string): void => { db().prepare('UPDATE project SET archived_at = ?, updated_at = ? WHERE id = ?').run(now(), now(), id); };
export const restoreProject = (id: string): void => { db().prepare('UPDATE project SET archived_at = NULL, updated_at = ? WHERE id = ?').run(now(), id); };

/* ---------------- tags on raw material ---------------- */

export function tagSource(sourceId: string, projectId: string, role: ProjectRole): void {
  if (!getProject(projectId)) throw new ProjectError('No such project.');
  if (!sources.getSource(sourceId)) throw new ProjectError('No such source.');
  db().prepare(`INSERT INTO source_project (source_id, project_id, role, created_at) VALUES (?,?,?,?)
    ON CONFLICT(source_id, project_id) DO UPDATE SET role = excluded.role, archived_at = NULL`).run(sourceId, projectId, role, now());
}
export const untagSource = (sourceId: string, projectId: string): void => {
  db().prepare('UPDATE source_project SET archived_at = ? WHERE source_id = ? AND project_id = ?').run(now(), sourceId, projectId);
};

/** The live projects a source is tagged with. */
export function tagsOfSource(sourceId: string): ProjectTag[] {
  return plainAll<{ project_id: string; title: string; role: ProjectRole }>(db().prepare(
    'SELECT sp.project_id, p.title, sp.role FROM source_project sp JOIN project p ON p.id = sp.project_id WHERE sp.source_id = ? AND sp.archived_at IS NULL AND p.archived_at IS NULL ORDER BY p.sort_order',
  ).all(sourceId)).map((r) => ({ projectId: r.project_id, title: r.title, role: r.role }));
}

/** Every source's tags at once, for the Sources page. */
export function allSourceTags(): Record<string, ProjectTag[]> {
  const out: Record<string, ProjectTag[]> = {};
  for (const r of plainAll<{ source_id: string; project_id: string; title: string; role: ProjectRole }>(db().prepare(
    'SELECT sp.source_id, sp.project_id, p.title, sp.role FROM source_project sp JOIN project p ON p.id = sp.project_id WHERE sp.archived_at IS NULL AND p.archived_at IS NULL ORDER BY p.sort_order',
  ).all())) (out[r.source_id] ??= []).push({ projectId: r.project_id, title: r.title, role: r.role });
  return out;
}

export function sourcesOfProject(projectId: string, role?: ProjectRole): TaggedSource[] {
  const rows = db().prepare(`SELECT source_id, role FROM source_project WHERE project_id = ? AND archived_at IS NULL ${role ? 'AND role = ?' : ''} ORDER BY created_at`)
    .all(...(role ? [projectId, role] : [projectId])) as { source_id: string; role: ProjectRole }[];
  return rows.map((r) => { const s = sources.getSource(r.source_id); return s && !s.archivedAt ? { ...s, role: r.role } : null; }).filter((x): x is TaggedSource => !!x);
}

/* ---------------- links ---------------- */

interface LinkRow {
  id: string; project_id: string; target: LinkTarget; target_id: string; origin: LinkOrigin; status: LinkStatus;
  reason: string | null; strength: 'core' | 'related' | null; turn_id: string | null; created_at: string; archived_at: string | null;
}
const toLink = (r: LinkRow): ProjectLink => ({ id: r.id, projectId: r.project_id, target: r.target, targetId: r.target_id, origin: r.origin, status: r.status, reason: r.reason, strength: r.strength, turnId: r.turn_id, createdAt: r.created_at });

export interface LinkInput { origin: LinkOrigin; reason?: string | null; strength?: 'core' | 'related' | null; turnId?: string | null }

/**
 * Links one thing to a project. The writer's and inherited links are confirmed; the garden's are suggestions. Rules:
 *  - a link the writer dismissed is never brought back — except by the writer themselves;
 *  - a confirmed link is never downgraded to a suggestion;
 *  - a suggestion is upgraded when the writer or a tagged source confirms it (and then belongs to that later turn);
 *  - a link archived by an undo can be made again.
 */
export function link(projectId: string, target: LinkTarget, targetId: string, input: LinkInput): 'created' | 'upgraded' | 'unchanged' {
  const status: LinkStatus = input.origin === 'garden' ? 'suggested' : 'confirmed';
  const reason = input.reason?.trim() || null;
  const t = now();
  const cur = db().prepare('SELECT * FROM project_link WHERE project_id = ? AND target = ? AND target_id = ?').get(projectId, target, targetId) as LinkRow | undefined;
  if (!cur) {
    db().prepare('INSERT INTO project_link (id, project_id, target, target_id, origin, status, reason, strength, turn_id, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)')
      .run(newId(), projectId, target, targetId, input.origin, status, reason, input.strength ?? null, input.turnId ?? null, t, t);
    return 'created';
  }
  const row = plain<LinkRow>(cur);
  if (row.archived_at) {
    if (row.status === 'dismissed' && input.origin !== 'writer') return 'unchanged';
    db().prepare('UPDATE project_link SET origin=?, status=?, reason=?, strength=?, turn_id=?, archived_at=NULL, updated_at=? WHERE id=?')
      .run(input.origin, status, reason ?? row.reason, input.strength ?? row.strength, input.turnId ?? null, t, row.id);
    return 'created';
  }
  if (row.status === 'dismissed') {
    if (input.origin !== 'writer') return 'unchanged';
    db().prepare("UPDATE project_link SET origin='writer', status='confirmed', updated_at=? WHERE id=?").run(t, row.id);
    return 'upgraded';
  }
  if (row.status === 'suggested' && status === 'confirmed') {
    db().prepare('UPDATE project_link SET origin=?, status=?, reason=COALESCE(?, reason), turn_id=?, updated_at=? WHERE id=?').run(input.origin, status, reason, input.turnId ?? null, t, row.id);
    return 'upgraded';
  }
  return 'unchanged';
}

function setLinkStatus(id: string, status: LinkStatus): ProjectLink {
  const r = db().prepare('SELECT * FROM project_link WHERE id = ?').get(id);
  if (!r) throw new ProjectError('No such link.');
  db().prepare('UPDATE project_link SET status = ?, updated_at = ? WHERE id = ?').run(status, now(), id);
  return toLink(plain<LinkRow>(db().prepare('SELECT * FROM project_link WHERE id = ?').get(id)));
}
/** The writer agrees with the garden's suggestion. */
export const keep = (id: string): ProjectLink => setLinkStatus(id, 'confirmed');
/** "Not this project" — remembered, so it is never suggested again. */
export const dismiss = (id: string): ProjectLink => setLinkStatus(id, 'dismissed');

/** A project's live links (dismissed ones only when asked). */
export function linksFor(projectId: string, includeDismissed = false): ProjectLink[] {
  return plainAll<LinkRow>(db().prepare(`SELECT * FROM project_link WHERE project_id = ? AND archived_at IS NULL ${includeDismissed ? '' : "AND status != 'dismissed'"} ORDER BY created_at`).all(projectId)).map(toLink);
}

/** Every target already linked or dismissed for a project — what the garden must not suggest again. */
export function knownTargets(projectId: string): Set<string> {
  return new Set((db().prepare('SELECT target, target_id FROM project_link WHERE project_id = ? AND (archived_at IS NULL OR status = \'dismissed\')').all(projectId) as { target: string; target_id: string }[]).map((r) => `${r.target}:${r.target_id}`));
}

/** Records that the garden judged these items for a project against this version of its description (`basis`). */
export function markSeen(projectId: string, keys: string[], basis: string): void {
  const stmt = db().prepare(`INSERT INTO project_seen (project_id, target, target_id, basis_hash, seen_at) VALUES (?,?,?,?,?)
    ON CONFLICT(project_id, target, target_id) DO UPDATE SET basis_hash = excluded.basis_hash, seen_at = excluded.seen_at`);
  const t = now();
  for (const k of keys) { const [target, id] = k.split(':'); stmt.run(projectId, target!, id!, basis, t); }
}
/** What the garden has already judged against this same description — not asked about again until the description changes. */
export function seenTargets(projectId: string, basis: string): Set<string> {
  return new Set((db().prepare('SELECT target, target_id FROM project_seen WHERE project_id = ? AND basis_hash = ?').all(projectId, basis) as { target: string; target_id: string }[]).map((r) => `${r.target}:${r.target_id}`));
}

/** entry id → the (live, not dismissed) projects it belongs to: the chips on entries in the whole garden. */
export function projectsByEntry(): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const r of db().prepare(`SELECT l.target_id, l.project_id FROM project_link l JOIN project p ON p.id = l.project_id
    WHERE l.target = 'entry' AND l.archived_at IS NULL AND l.status != 'dismissed' AND p.archived_at IS NULL ORDER BY p.sort_order`).all() as { target_id: string; project_id: string }[]) {
    (out[r.target_id] ??= []).push(r.project_id);
  }
  return out;
}

/** Undo a linking turn (or the links a filing turn inherited): archive what it made. */
export function undoLinkTurn(turnId: string): number {
  return Number(db().prepare('UPDATE project_link SET archived_at = ?, updated_at = ? WHERE turn_id = ? AND archived_at IS NULL').run(now(), now(), turnId).changes);
}

/* ---------------- provenance ---------------- */

/** The sources behind a turn: the one pasted source, or every file of an import batch. */
export function sourcesOfTurn(turnId: string): string[] {
  const turn = garden.getTurn(turnId);
  if (!turn) return [];
  return turn.sourceId ? [turn.sourceId] : imports.sourceIdsForTurn(turnId);
}

/** Every turn that filed material from a source (its paste, or the import batches that carried it). */
export function turnsOfSource(sourceId: string): string[] {
  const direct = (db().prepare('SELECT id FROM turn WHERE source_id = ?').all(sourceId) as { id: string }[]).map((r) => r.id);
  const batches = (db().prepare('SELECT turn_id, source_ids_json FROM import_batch WHERE turn_id IS NOT NULL AND source_ids_json LIKE ?').all(`%${sourceId}%`) as { turn_id: string; source_ids_json: string }[])
    .filter((r) => (JSON.parse(r.source_ids_json) as string[]).some((ref) => ref.split('@')[0] === sourceId)).map((r) => r.turn_id);
  return [...new Set([...direct, ...batches])];
}

/** The entries a source fed: any entry one of its turns created or extended. */
export function entriesFromSource(sourceId: string, entries: GardenEntry[] = garden.listEntries()): GardenEntry[] {
  const turns = new Set(turnsOfSource(sourceId));
  return entries.filter((e) => e.turnIds.some((t) => turns.has(t)));
}

/* ---------------- counts for the Projects page ---------------- */

export function summaries(): ProjectSummary[] {
  const liveEntries = new Map(garden.listEntries().map((e) => [e.id, e]));
  return listProjects().map((p) => {
    const links = linksFor(p.id);
    const entryLinks = links.filter((l) => l.target === 'entry' && liveEntries.has(l.targetId));
    return {
      ...p,
      entries: entryLinks.length,
      ownIdeas: links.filter((l) => l.target === 'own_entry').length,
      notes: links.filter((l) => l.target === 'margin').length,
      quotes: links.filter((l) => l.target === 'quote').length,
      sources: sourcesOfProject(p.id).length,
      suggested: links.filter((l) => l.status === 'suggested').length,
      words: entryLinks.reduce((n, l) => n + garden.wordCount(liveEntries.get(l.targetId)!.bodyMd), 0),
    };
  });
}
