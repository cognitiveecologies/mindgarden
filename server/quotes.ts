import { createHash } from 'node:crypto';
import { getDb, plainAll, newId, now, tx, packEmbedding, unpackEmbedding } from './db.ts';
import type { Quote, QuoteCandidate, QuoteFilters, QuotePage } from '../shared/types.ts';

/**
 * The quote bank: other people's words, kept exactly as the source has them.
 * A quote is never paraphrased and never deleted (archived at most); the same
 * text is stored once. A quote is only added from text that really contains it
 * — a Readwise highlight as the file has it, or a pasted quote that
 * `quoteParse` found word for word in the paste.
 */

const db = () => getDb();

interface QuoteRow {
  id: string; text: string; author: string | null; work: string | null; locator: string | null; source_id: string | null; created_at: string;
  work_id?: string | null; role?: string | null; role_source?: string; techniques_json?: string; concepts_json?: string; gloss?: string | null; color?: string | null; note_text?: string | null;
}
/** Every column a Quote is built from — one list, so a new field is added in one place. */
export const QCOLS = 'id,text,author,work,locator,source_id,created_at,work_id,role,role_source,techniques_json,concepts_json,gloss,color,note_text';
const list = (s: string | undefined): string[] => { try { return JSON.parse(s ?? '[]') as string[]; } catch { return []; } };
export const toQuote = (r: QuoteRow): Quote => ({
  id: r.id, text: r.text, author: r.author, work: r.work, locator: r.locator, sourceId: r.source_id, createdAt: r.created_at,
  workId: r.work_id ?? null, role: (r.role as Quote['role']) ?? null, roleSource: (r.role_source as Quote['roleSource']) ?? 'default',
  techniques: list(r.techniques_json), concepts: list(r.concepts_json), gloss: r.gloss ?? null, color: r.color ?? null, noteText: r.note_text ?? null,
});

const textHash = (text: string): string => createHash('sha256').update(text.toLowerCase().replace(/\s+/g, ' ').trim()).digest('hex');

/** `ids` are the quotes now in the bank for these inputs — new or already there — so a caller can link them to a project. */
export function addQuotes(inputs: (QuoteCandidate & { sourceId?: string | null })[]): { added: number; duplicates: number; ids: string[] } {
  return tx(() => {
    let added = 0; let duplicates = 0;
    const ids: string[] = [];
    const stmt = db().prepare('INSERT OR IGNORE INTO quote (id,text,author,work,locator,source_id,text_hash,created_at,work_id,color,note_text,note_start,note_end) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)');
    const byHash = db().prepare('SELECT id FROM quote WHERE text_hash = ?');
    // A highlight already in the bank that now arrives WITH a note (the note was added in Kindle later) picks the note up —
    // and its source, so the note's character range points into the text it was really read from.
    const addNote = db().prepare('UPDATE quote SET note_text = ?, note_start = ?, note_end = ?, source_id = ?, note_placed_at = NULL WHERE id = ? AND note_text IS NULL');
    const addColor = db().prepare('UPDATE quote SET color = ? WHERE id = ? AND color IS NULL');
    for (const q of inputs) {
      const text = q.text.trim();
      if (!text) continue;
      const hash = textHash(text);
      const workId = q.work?.trim() ? ensureWork(q.work.trim(), q.author?.trim() || '', q.category ?? null) : null;
      const r = stmt.run(newId(), text, q.author?.trim() || null, q.work?.trim() || null, q.locator?.trim() || null, q.sourceId ?? null, hash, now(),
        workId, q.color ?? null, q.note?.text ?? null, q.note?.start ?? null, q.note?.end ?? null);
      if (Number(r.changes)) added += 1; else duplicates += 1;
      const id = (byHash.get(hash) as { id: string }).id;
      ids.push(id);
      if (!Number(r.changes)) {
        if (q.note && q.sourceId) addNote.run(q.note.text, q.note.start, q.note.end, q.sourceId, id);
        if (q.color) addColor.run(q.color, id);
      }
    }
    return { added, duplicates, ids };
  });
}

/** The work (book / article) a highlight belongs to — created on first sight, so every quote can be grouped under a book. */
export function ensureWork(title: string, author: string, category: string | null): string {
  const existing = db().prepare('SELECT id FROM work WHERE title = ? AND author = ?').get(title, author) as { id: string } | undefined;
  if (existing) return existing.id;
  const id = newId();
  db().prepare('INSERT INTO work (id, title, author, category, created_at) VALUES (?,?,?,?,?)').run(id, title, author, category, now());
  return id;
}

export const quoteIdsFromSource = (sourceId: string): string[] =>
  (db().prepare('SELECT id FROM quote WHERE source_id = ? AND archived_at IS NULL').all(sourceId) as { id: string }[]).map((r) => r.id);

export function getQuotes(ids: string[]): Quote[] {
  if (ids.length === 0) return [];
  return plainAll<QuoteRow>(db().prepare(`SELECT ${QCOLS} FROM quote WHERE archived_at IS NULL AND id IN (${ids.map(() => '?').join(',')})`).all(...ids)).map(toQuote);
}

/** Adds each quote's work kind (fiction / nonfiction…), so a card can say what it came from. */
export function withWorkKinds(quotes: Quote[]): Quote[] {
  const ids = [...new Set(quotes.map((q) => q.workId).filter((x): x is string => !!x))];
  if (ids.length === 0) return quotes;
  const kinds = new Map((db().prepare(`SELECT id, kind FROM work WHERE id IN (${ids.map(() => '?').join(',')})`).all(...ids) as { id: string; kind: Quote['workKind'] }[]).map((r) => [r.id, r.kind]));
  return quotes.map((q) => ({ ...q, workKind: q.workId ? kinds.get(q.workId) ?? null : null }));
}

export function listQuotes(opts: QuoteFilters & { limit?: number; offset?: number } = {}): QuotePage {
  const where = ['q.archived_at IS NULL']; const args: (string | number)[] = [];
  const join = [opts.kind ? 'JOIN work w ON w.id = q.work_id' : '', opts.strand ? 'JOIN quote_strand_member sm ON sm.quote_id = q.id' : '', opts.entryId ? 'JOIN quote_entry qe ON qe.quote_id = q.id AND qe.archived_at IS NULL' : ''].filter(Boolean).join(' ');
  if (opts.q?.trim()) { where.push('(q.text LIKE ? OR q.author LIKE ? OR q.work LIKE ? OR q.note_text LIKE ? OR q.gloss LIKE ?)'); const l = `%${opts.q.trim()}%`; args.push(l, l, l, l, l); }
  if (opts.author) { where.push('q.author = ?'); args.push(opts.author); }
  if (opts.work) { where.push('q.work = ?'); args.push(opts.work); }
  if (opts.workId) { where.push('q.work_id = ?'); args.push(opts.workId); }
  if (opts.kind) { where.push('w.kind = ?'); args.push(opts.kind); }
  if (opts.role) { where.push('q.role = ?'); args.push(opts.role); }
  if (opts.technique) { where.push('q.techniques_json LIKE ?'); args.push(`%${JSON.stringify(opts.technique).slice(1, -1)}%`); }
  if (opts.strand) { where.push('sm.strand_id = ?'); args.push(opts.strand); }
  if (opts.color) { where.push('q.color = ?'); args.push(opts.color); }
  if (opts.hasNote) where.push('q.note_text IS NOT NULL');
  if (opts.entryId) { where.push('qe.entry_id = ?'); args.push(opts.entryId); }
  const cols = QCOLS.split(',').map((c) => `q.${c}`).join(',');
  const total = (db().prepare(`SELECT COUNT(DISTINCT q.id) AS n FROM quote q ${join} WHERE ${where.join(' AND ')}`).get(...args) as { n: number }).n;
  const rows = plainAll<QuoteRow>(db().prepare(`SELECT DISTINCT ${cols} FROM quote q ${join} WHERE ${where.join(' AND ')} ORDER BY q.author, q.work, q.created_at, q.id LIMIT ? OFFSET ?`).all(...args, opts.limit ?? 200, opts.offset ?? 0));
  return { quotes: withWorkKinds(rows.map(toQuote)), total };
}

export interface WorkGroup { author: string | null; work: string | null; count: number }
export function listWorks(): WorkGroup[] {
  return plainAll<WorkGroup>(db().prepare('SELECT author, work, COUNT(*) AS count FROM quote WHERE archived_at IS NULL GROUP BY author, work ORDER BY author, work').all());
}

export const getQuote = (id: string): Quote | null => { const r = db().prepare(`SELECT ${QCOLS} FROM quote WHERE id = ?`).get(id); return r ? toQuote(r as unknown as QuoteRow) : null; };
export const archiveQuote = (id: string): void => { db().prepare('UPDATE quote SET archived_at = ? WHERE id = ?').run(now(), id); };
export const quoteCount = (): number => (db().prepare('SELECT COUNT(*) AS n FROM quote WHERE archived_at IS NULL').get() as { n: number }).n;

/* ---- embeddings (derived) ---- */

export function quotesWithoutEmbedding(limit = 500): { id: string; text: string }[] {
  return plainAll<{ id: string; text: string }>(db().prepare('SELECT id, text FROM quote WHERE embedding IS NULL AND archived_at IS NULL LIMIT ?').all(limit));
}
export const setQuoteEmbedding = (id: string, v: Float32Array): void => { db().prepare('UPDATE quote SET embedding = ? WHERE id = ?').run(packEmbedding(v), id); };
export function quoteEmbeddings(): Map<string, Float32Array> {
  const rows = db().prepare('SELECT id, embedding FROM quote WHERE embedding IS NOT NULL AND archived_at IS NULL').all() as { id: string; embedding: Uint8Array }[];
  return new Map(rows.map((r) => [r.id, unpackEmbedding(r.embedding)]));
}

/* ---- featured quotes: the few that most bear on a section ---- */

export function featuredForSections(): Map<string, Quote[]> {
  const rows = plainAll<QuoteRow & { section_id: string }>(db().prepare(
    `SELECT ${QCOLS.split(',').map((c) => `q.${c}`).join(',')},f.section_id FROM quote_feature f JOIN quote q ON q.id = f.quote_id
     JOIN section s ON s.id = f.section_id WHERE q.archived_at IS NULL AND s.archived_at IS NULL ORDER BY f.section_id, f.rank`).all());
  const out = new Map<string, Quote[]>();
  for (const r of rows) out.set(r.section_id, [...(out.get(r.section_id) ?? []), toQuote(r)]);
  return out;
}

/** Replaces the featured quotes of one section (derived data — the quotes themselves are untouched). */
export function setFeatured(sectionId: string, quoteIds: string[]): void {
  tx(() => {
    db().prepare('DELETE FROM quote_feature WHERE section_id = ?').run(sectionId);
    const ins = db().prepare('INSERT OR IGNORE INTO quote_feature (section_id, quote_id, rank) VALUES (?,?,?)');
    quoteIds.forEach((id, i) => ins.run(sectionId, id, i));
  });
}
