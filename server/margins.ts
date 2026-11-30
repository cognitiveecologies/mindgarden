import { createHash } from 'node:crypto';
import { getDb, plainAll, newId, now, tx } from './db.ts';
import * as sources from './sources.ts';
import type { MarginNote, OwnEntry } from '../shared/types.ts';

/**
 * The writer's own writing, placed beside the textbook. The words never leave
 * `source.text_md`: a margin row is only a *pointer* (source + character range)
 * with a one-line gist, so the margin can only ever show words they actually
 * wrote. Like the Living Doc's units, Claude only decides *where* a passage
 * goes. Margins are archived, never deleted, and a placement turn can be undone
 * by archiving what it made.
 */

const db = () => getDb();

export interface Unit { key: string; start: number; end: number; text: string }

export const unitKey = (sourceId: string, start: number, text: string): string => createHash('sha1').update(`${sourceId}\n${start}\n${text}`).digest('hex').slice(0, 12);

interface MarginRow {
  id: string; source_id: string; unit_key: string; char_start: number; char_end: number; entry_id: string | null; own_entry_id: string | null;
  section_hint_id: string | null; gist: string; stance: 'current' | 'earlier'; created_at: string;
}

function toNote(r: MarginRow, cache: Map<string, { title: string; text: string; date: string } | null>): MarginNote | null {
  let src = cache.get(r.source_id);
  if (src === undefined) {
    const meta = sources.getSource(r.source_id);
    const text = sources.getSourceText(r.source_id);
    src = meta && text !== null ? { title: meta.title, text, date: sources.sourceDate(meta) } : null;
    cache.set(r.source_id, src);
  }
  if (!src) return null;
  return {
    id: r.id, sourceId: r.source_id, sourceTitle: src.title, entryId: r.entry_id, ownEntryId: r.own_entry_id, sectionHintId: r.section_hint_id,
    text: src.text.slice(r.char_start, r.char_end), gist: r.gist, stance: r.stance, date: src.date,
  };
}

export function listMargins(): MarginNote[] {
  const rows = plainAll<MarginRow>(db().prepare('SELECT * FROM margin WHERE archived_at IS NULL ORDER BY created_at, char_start').all());
  const cache = new Map<string, { title: string; text: string; date: string } | null>();
  return rows.map((r) => toNote(r, cache)).filter((n): n is MarginNote => !!n)
    .sort((a, b) => a.date.localeCompare(b.date));
}

export function listOwnEntries(): OwnEntry[] {
  const notes = listMargins();
  return plainAll<{ id: string; section_id: string | null; title: string; gist: string; created_at: string }>(
    db().prepare('SELECT id, section_id, title, gist, created_at FROM own_entry WHERE archived_at IS NULL ORDER BY created_at').all(),
  ).map((r) => ({ id: r.id, sectionId: r.section_id, title: r.title, gist: r.gist, createdAt: r.created_at, notes: notes.filter((n) => n.ownEntryId === r.id) }));
}

/** Source ids whose passages already have a margin row (so re-placing only does what is new). */
export function placedUnitKeys(sourceId: string): Set<string> {
  return new Set((db().prepare('SELECT unit_key FROM margin WHERE source_id = ?').all(sourceId) as { unit_key: string }[]).map((r) => r.unit_key));
}

export interface PlacementInput {
  turnId: string | null;
  sourceId: string;
  unit: Unit;
  entryId: string | null;
  ownEntryId: string | null;
  sectionHintId: string | null;
  gist: string;
}

export function createOwnEntry(input: { sectionId: string | null; title: string; gist?: string; turnId: string | null }): string {
  const id = newId();
  db().prepare('INSERT INTO own_entry (id, section_id, title, gist, turn_id, created_at) VALUES (?,?,?,?,?,?)').run(id, input.sectionId, input.title.trim(), input.gist ?? '', input.turnId, now());
  return id;
}

export function addMargin(p: PlacementInput): string | null {
  const id = newId();
  const r = db().prepare('INSERT OR IGNORE INTO margin (id, source_id, unit_key, char_start, char_end, entry_id, own_entry_id, section_hint_id, gist, turn_id, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)')
    .run(id, p.sourceId, p.unit.key, p.unit.start, p.unit.end, p.entryId, p.ownEntryId, p.sectionHintId, p.gist.trim(), p.turnId, now());
  return Number(r.changes) ? id : null;
}

export const markEarlier = (marginId: string): void => { db().prepare("UPDATE margin SET stance = 'earlier' WHERE id = ?").run(marginId); };

/** What the writer has already placed on an entry, newest last — shown to the placer so a later note can supersede an earlier one. */
export function marginsOnEntries(entryIds: string[]): Map<string, { id: string; gist: string; date: string }[]> {
  const out = new Map<string, { id: string; gist: string; date: string }[]>();
  if (entryIds.length === 0) return out;
  const marks = entryIds.map(() => '?').join(',');
  const rows = plainAll<MarginRow>(db().prepare(`SELECT * FROM margin WHERE archived_at IS NULL AND stance = 'current' AND entry_id IN (${marks})`).all(...entryIds));
  for (const r of rows) {
    const src = sources.getSource(r.source_id);
    if (!src) continue;
    const list = out.get(r.entry_id!) ?? [];
    list.push({ id: r.id, gist: r.gist, date: sources.sourceDate(src) });
    out.set(r.entry_id!, list);
  }
  return out;
}

/** Takes a note out of the margin (archived, not deleted — its words are still in the source). */
export const archiveMargin = (id: string): void => { db().prepare('UPDATE margin SET archived_at = ? WHERE id = ?').run(now(), id); };

/** Moves a note onto another entry (or back to the unplaced list) by the writer's own hand. */
export function moveMargin(id: string, entryId: string | null): void {
  db().prepare('UPDATE margin SET entry_id = ?, own_entry_id = NULL WHERE id = ?').run(entryId, id);
}

/** What a placement turn made — margin notes and own ideas — for the project layer to link. */
export function madeByTurn(turnId: string): { margins: string[]; ownEntries: string[] } {
  return {
    margins: (db().prepare('SELECT id FROM margin WHERE turn_id = ? AND archived_at IS NULL').all(turnId) as { id: string }[]).map((r) => r.id),
    ownEntries: (db().prepare('SELECT id FROM own_entry WHERE turn_id = ? AND archived_at IS NULL').all(turnId) as { id: string }[]).map((r) => r.id),
  };
}

/** Margin notes cut from one source, and the own ideas they sit under. */
export function fromSource(sourceId: string): { margins: string[]; ownEntries: string[] } {
  const rows = db().prepare('SELECT id, own_entry_id FROM margin WHERE source_id = ? AND archived_at IS NULL').all(sourceId) as { id: string; own_entry_id: string | null }[];
  return { margins: rows.map((r) => r.id), ownEntries: [...new Set(rows.map((r) => r.own_entry_id).filter((x): x is string => !!x))] };
}

/** Undo a placement turn: archive the notes and own-entries it created. */
export function undoPlacementTurn(turnId: string): number {
  return tx(() => {
    const t = now();
    const a = db().prepare('UPDATE margin SET archived_at = ? WHERE turn_id = ? AND archived_at IS NULL').run(t, turnId);
    db().prepare('UPDATE own_entry SET archived_at = ? WHERE turn_id = ? AND archived_at IS NULL').run(t, turnId);
    return Number(a.changes);
  });
}
