import { createHash } from 'node:crypto';
import { getDb, plain, plainAll, newId, now } from './db.ts';
import type { Source, SourceKind } from '../shared/types.ts';

/**
 * Every input — a paste, an uploaded file, a note from the vault — is kept as a
 * `source`, word for word, forever. Entries, margin notes and quotes all point
 * back at one. A source is never deleted (archived at most), and the same text
 * of the same kind is only ever stored once (`content_hash`), so importing a
 * vault twice does nothing the second time.
 */

const db = () => getDb();

interface SourceRow {
  id: string; kind: SourceKind; title: string; origin: Source['origin']; vault_path: string | null; folder: string | null;
  written_on: string | null; created_at: string; archived_at: string | null; len: number;
}
const COLS = 'id, kind, title, origin, vault_path, folder, written_on, created_at, archived_at, length(text_md) AS len';
const toSource = (r: SourceRow): Source => ({ id: r.id, kind: r.kind, title: r.title, origin: r.origin, vaultPath: r.vault_path, folder: r.folder, writtenOn: r.written_on, createdAt: r.created_at, archivedAt: r.archived_at, length: r.len });

export const hashText = (text: string): string => createHash('sha256').update(text).digest('hex');

export interface NewSource {
  kind: SourceKind; title: string; textMd: string; origin: Source['origin'];
  vaultPath?: string | null; folder?: string | null; writtenOn?: string | null; importId?: string | null;
}

/** Returns the stored source, and whether it was new. The same text of the same kind is never stored twice. */
export function createSource(input: NewSource): { source: Source; created: boolean } {
  const hash = hashText(input.textMd);
  const existing = db().prepare(`SELECT ${COLS} FROM source WHERE kind = ? AND content_hash = ?`).get(input.kind, hash);
  if (existing) return { source: toSource(plain<SourceRow>(existing)), created: false };
  const id = newId();
  db().prepare('INSERT INTO source (id,kind,title,text_md,origin,vault_path,folder,content_hash,written_on,import_id,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)')
    .run(id, input.kind, input.title.trim() || 'Untitled', input.textMd, input.origin, input.vaultPath ?? null, input.folder ?? null, hash, input.writtenOn ?? null, input.importId ?? null, now());
  return { source: getSource(id)!, created: true };
}

export function getSource(id: string): Source | null {
  const r = db().prepare(`SELECT ${COLS} FROM source WHERE id = ?`).get(id);
  return r ? toSource(plain<SourceRow>(r)) : null;
}

export const getSourceText = (id: string): string | null => (db().prepare('SELECT text_md FROM source WHERE id = ?').get(id) as { text_md: string } | undefined)?.text_md ?? null;

export function listSources(opts: { kind?: SourceKind; q?: string; limit?: number } = {}): Source[] {
  const where: string[] = ['archived_at IS NULL'];
  const args: (string | number)[] = [];
  if (opts.kind) { where.push('kind = ?'); args.push(opts.kind); }
  if (opts.q?.trim()) { where.push('(title LIKE ? OR text_md LIKE ?)'); const like = `%${opts.q.trim()}%`; args.push(like, like); }
  args.push(opts.limit ?? 500);
  return plainAll<SourceRow>(db().prepare(`SELECT ${COLS} FROM source WHERE ${where.join(' AND ')} ORDER BY COALESCE(written_on, created_at) DESC LIMIT ?`).all(...args)).map(toSource);
}

export const archiveSource = (id: string): void => { db().prepare('UPDATE source SET archived_at = ? WHERE id = ?').run(now(), id); };

/** The date a source counts as written: its own, else the day it was added. */
export const sourceDate = (s: Pick<Source, 'writtenOn' | 'createdAt'>): string => s.writtenOn ?? s.createdAt.slice(0, 10);

export function listByImport(importId: string): { id: string; kind: SourceKind; folder: string | null; title: string; length: number }[] {
  return plainAll<{ id: string; kind: SourceKind; folder: string | null; title: string; length: number }>(
    getDb().prepare('SELECT id, kind, folder, title, length(text_md) AS length FROM source WHERE import_id = ? AND archived_at IS NULL ORDER BY folder, title').all(importId));
}
