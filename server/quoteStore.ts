import { getDb, plainAll, newId, now, tx } from './db.ts';
import { QCOLS, toQuote, withWorkKinds, ensureWork } from './quotes.ts';
import { defaultRole, feedsTextbook, type HighlightRole, type WorkKind } from '../shared/quoteReading.ts';
import type { AuthorNote, CommonplaceGroup, Quote, QuoteStrand, Work } from '../shared/types.ts';

/**
 * Everything the garden knows about HOW a highlight is read: its work (book / article) and that work's kind, the role
 * each highlight was kept for, which textbook entries were distilled from it, what the writer wrote under it, the author
 * notes and the strands across everything highlighted. All derived or Claude-made, and every Claude judgement is
 * overridable — a `writer` source always wins and is never overwritten.
 */

const db = () => getDb();

/* ---------------- works ---------------- */

interface WorkRow { id: string; title: string; author: string; category: string | null; kind: WorkKind | null; kind_source: 'claude' | 'writer' | null; genre: string | null; year: string | null; reason: string | null }

/** Quotes that came in before works existed (or from a paste) get a work from their author + title. */
export function backfillWorks(): number {
  const rows = db().prepare("SELECT id, author, work FROM quote WHERE work_id IS NULL AND archived_at IS NULL AND work IS NOT NULL AND work <> ''").all() as { id: string; author: string | null; work: string }[];
  return tx(() => {
    for (const r of rows) db().prepare('UPDATE quote SET work_id = ? WHERE id = ?').run(ensureWork(r.work, r.author ?? '', null), r.id);
    return rows.length;
  });
}

export function listWorks(): Work[] {
  const rows = plainAll<WorkRow>(db().prepare(`SELECT * FROM work WHERE id IN (SELECT DISTINCT work_id FROM quote WHERE archived_at IS NULL AND work_id IS NOT NULL) ORDER BY author, title`).all());
  const counts = new Map<string, Work['counts']>();
  for (const c of db().prepare(`SELECT work_id, COUNT(*) AS total, SUM(role = 'craft') AS craft, SUM(role = 'idea') AS idea, SUM(read_at IS NULL) AS unread, SUM(note_text IS NOT NULL) AS notes
    FROM quote WHERE archived_at IS NULL AND work_id IS NOT NULL GROUP BY work_id`).all() as { work_id: string; total: number; craft: number | null; idea: number | null; unread: number | null; notes: number | null }[]) {
    counts.set(c.work_id, { total: c.total, craft: c.craft ?? 0, idea: c.idea ?? 0, unread: c.unread ?? 0, withNotes: c.notes ?? 0 });
  }
  const distilled = new Map((db().prepare('SELECT work_id, MAX(distilled_at) AS d FROM quote WHERE work_id IS NOT NULL GROUP BY work_id').all() as { work_id: string; d: string | null }[]).map((r) => [r.work_id, r.d]));
  const entries = new Map<string, { id: string; title: string }[]>();
  for (const e of db().prepare(`SELECT DISTINCT q.work_id, e.id, e.title FROM quote_entry qe JOIN quote q ON q.id = qe.quote_id JOIN entry e ON e.id = qe.entry_id
    WHERE qe.archived_at IS NULL AND e.archived_at IS NULL AND q.work_id IS NOT NULL`).all() as { work_id: string; id: string; title: string }[]) {
    entries.set(e.work_id, [...(entries.get(e.work_id) ?? []), { id: e.id, title: e.title }]);
  }
  return rows.map((r) => ({
    id: r.id, title: r.title, author: r.author, category: r.category, kind: r.kind, kindSource: r.kind_source, genre: r.genre, year: r.year, reason: r.reason,
    counts: counts.get(r.id) ?? { total: 0, craft: 0, idea: 0, unread: 0, withNotes: 0 }, distilledAt: distilled.get(r.id) ?? null, entries: entries.get(r.id) ?? [],
  }));
}

export function getWork(id: string): Work | null { return listWorks().find((w) => w.id === id) ?? null; }

/** Works with no kind yet, with a few of their highlights so Claude can tell what sort of writing it is. */
export function unclassifiedWorks(sample = 3): { id: string; title: string; author: string; category: string | null; samples: string[] }[] {
  return plainAll<WorkRow>(db().prepare('SELECT * FROM work WHERE kind IS NULL AND id IN (SELECT DISTINCT work_id FROM quote WHERE archived_at IS NULL AND work_id IS NOT NULL) ORDER BY title').all()).map((w) => ({
    id: w.id, title: w.title, author: w.author, category: w.category,
    samples: (db().prepare('SELECT text FROM quote WHERE work_id = ? AND archived_at IS NULL ORDER BY length(text) DESC LIMIT ?').all(w.id, sample) as { text: string }[]).map((r) => r.text.slice(0, 400)),
  }));
}

/**
 * Sets a work's kind. Claude's answer never replaces the writer's. The kind only sets the DEFAULT role: highlights whose role
 * nobody has decided yet (`role_source = 'default'`) follow it; anything Claude read or the writer set is left as it is.
 */
export function setWorkKind(id: string, kind: WorkKind, source: 'claude' | 'writer', extra: { genre?: string | null; year?: string | null; reason?: string | null } = {}): boolean {
  return tx(() => {
    const cur = db().prepare('SELECT kind_source FROM work WHERE id = ?').get(id) as { kind_source: string | null } | undefined;
    if (!cur) return false;
    if (cur.kind_source === 'writer' && source !== 'writer') return false;
    db().prepare('UPDATE work SET kind = ?, kind_source = ?, genre = COALESCE(?, genre), year = COALESCE(?, year), reason = COALESCE(?, reason) WHERE id = ?')
      .run(kind, source, extra.genre ?? null, extra.year ?? null, extra.reason ?? null, id);
    const role = defaultRole(kind);
    db().prepare("UPDATE quote SET role = ? WHERE work_id = ? AND role_source = 'default'").run(role, id);
    return true;
  });
}

/** After the writer changes a book's kind: its highlights are read again (theirs are kept), and distilling can happen anew. */
export function markWorkUnread(workId: string): void {
  db().prepare("UPDATE quote SET read_at = NULL WHERE work_id = ? AND role_source <> 'writer'").run(workId);
}

/* ---------------- reading each highlight ---------------- */

export interface UnreadQuote { id: string; workId: string; text: string; note: string | null; defaultRole: HighlightRole | null }

/** Highlights not read yet, grouped by work in reading order, up to `limit`. */
export function unreadQuotes(limit: number): { work: Work; quotes: UnreadQuote[] }[] {
  const rows = db().prepare(`SELECT q.id, q.work_id, q.text, q.note_text, q.role FROM quote q WHERE q.archived_at IS NULL AND q.read_at IS NULL AND q.work_id IS NOT NULL
    ORDER BY q.work_id, q.created_at, q.id LIMIT ?`).all(limit) as { id: string; work_id: string; text: string; note_text: string | null; role: HighlightRole | null }[];
  const works = new Map(listWorks().map((w) => [w.id, w]));
  const out = new Map<string, { work: Work; quotes: UnreadQuote[] }>();
  for (const r of rows) {
    const work = works.get(r.work_id);
    if (!work) continue;
    const g = out.get(r.work_id) ?? { work, quotes: [] };
    g.quotes.push({ id: r.id, workId: r.work_id, text: r.text, note: r.note_text, defaultRole: r.role });
    out.set(r.work_id, g);
  }
  return [...out.values()];
}
export const unreadCount = (): number => (db().prepare('SELECT COUNT(*) AS n FROM quote WHERE archived_at IS NULL AND read_at IS NULL AND work_id IS NOT NULL').get() as { n: number }).n;

export interface Reading { role: HighlightRole | null; techniques: string[]; concepts: string[]; gloss: string | null }

/** Records a reading. A role the writer set themselves is never overwritten; the rest of the reading (tags, gloss) still is. */
export function applyReading(quoteId: string, r: Reading): void {
  const cur = db().prepare('SELECT role, role_source FROM quote WHERE id = ?').get(quoteId) as { role: string | null; role_source: string } | undefined;
  if (!cur) return;
  const keepRole = cur.role_source === 'writer';
  const role = keepRole ? cur.role : (r.role ?? cur.role);
  const source = keepRole ? 'writer' : (r.role && r.role !== cur.role ? 'claude' : cur.role_source === 'claude' ? 'claude' : 'default');
  db().prepare('UPDATE quote SET role = ?, role_source = ?, techniques_json = ?, concepts_json = ?, gloss = ?, read_at = ? WHERE id = ?')
    .run(role, source, JSON.stringify(r.techniques), JSON.stringify(r.concepts), r.gloss, now(), quoteId);
}
/** A highlight that Claude's answer skipped: it keeps its default, and is marked read so it is not asked about forever. */
export const markRead = (quoteId: string): void => { db().prepare('UPDATE quote SET read_at = ? WHERE id = ?').run(now(), quoteId); };

/** The writer flips one highlight. It sticks: later readings never change it. */
export function setRoleByWriter(quoteId: string, role: HighlightRole): void {
  db().prepare("UPDATE quote SET role = ?, role_source = 'writer', distilled_at = CASE WHEN ? = 'idea' THEN NULL ELSE distilled_at END WHERE id = ?").run(role, role, quoteId);
}

/* ---------------- distilling a book into the textbook ---------------- */

export interface DistilQuote { id: string; text: string; note: string | null }
/** The idea highlights of a work not yet distilled into the textbook. */
export function undistilledIdeas(workId: string): DistilQuote[] {
  return (db().prepare("SELECT id, text, note_text FROM quote WHERE work_id = ? AND role = 'idea' AND distilled_at IS NULL AND archived_at IS NULL ORDER BY created_at, rowid").all(workId) as { id: string; text: string; note_text: string | null }[])
    .map((r) => ({ id: r.id, text: r.text, note: r.note_text }));
}
/** Works that feed the textbook with idea highlights still waiting to be distilled. */
export function worksToDistil(): { work: Work; waiting: number }[] {
  const waiting = new Map((db().prepare("SELECT work_id, COUNT(*) AS n FROM quote WHERE role = 'idea' AND distilled_at IS NULL AND archived_at IS NULL AND work_id IS NOT NULL GROUP BY work_id").all() as { work_id: string; n: number }[]).map((r) => [r.work_id, r.n]));
  return listWorks().filter((w) => feedsTextbook(w.kind) && waiting.has(w.id)).map((w) => ({ work: w, waiting: waiting.get(w.id)! }));
}
/** Every highlight shown to a finished turn counts as consumed (cited or not); the turn is remembered so undoing it frees them all. */
export function markDistilled(quoteIds: string[], turnId: string | null = null): void {
  const st = db().prepare('UPDATE quote SET distilled_at = ?, distilled_turn = ? WHERE id = ?');
  tx(() => { for (const id of quoteIds) st.run(now(), turnId, id); });
}
/** Highlights shown to the librarian in a turn become linked evidence of what it filed. */
export function linkQuoteToEntry(quoteId: string, entryId: string, turnId: string | null): void {
  db().prepare('INSERT INTO quote_entry (quote_id, entry_id, turn_id, created_at) VALUES (?,?,?,?) ON CONFLICT(quote_id, entry_id) DO UPDATE SET archived_at = NULL, turn_id = COALESCE(quote_entry.turn_id, excluded.turn_id)')
    .run(quoteId, entryId, turnId, now());
}
/** Undoing a filing turn archives the links it made (and makes those highlights distillable again). */
export function archiveLinksOfTurn(turnId: string): number {
  return tx(() => {
    const linked = (db().prepare('SELECT quote_id FROM quote_entry WHERE turn_id = ? AND archived_at IS NULL').all(turnId) as { quote_id: string }[]).map((r) => r.quote_id);
    db().prepare('UPDATE quote_entry SET archived_at = ? WHERE turn_id = ? AND archived_at IS NULL').run(now(), turnId);
    const freed = db().prepare('UPDATE quote SET distilled_at = NULL, distilled_turn = NULL WHERE distilled_turn = ?').run(turnId);
    const st = db().prepare('UPDATE quote SET distilled_at = NULL, distilled_turn = NULL WHERE id = ?');
    for (const id of linked) st.run(id);
    return Math.max(linked.length, Number(freed.changes));
  });
}
export function quotesOfEntry(entryId: string): Quote[] {
  const cols = QCOLS.split(',').map((c) => `q.${c}`).join(',');
  return withWorkKinds(plainAll<Parameters<typeof toQuote>[0]>(db().prepare(`SELECT ${cols} FROM quote_entry qe JOIN quote q ON q.id = qe.quote_id WHERE qe.entry_id = ? AND qe.archived_at IS NULL AND q.archived_at IS NULL ORDER BY q.work, q.created_at`).all(entryId)).map(toQuote));
}
export function evidenceCounts(): Record<string, number> {
  return Object.fromEntries((db().prepare('SELECT entry_id, COUNT(*) AS n FROM quote_entry WHERE archived_at IS NULL GROUP BY entry_id').all() as { entry_id: string; n: number }[]).map((r) => [r.entry_id, r.n]));
}

/* ---------------- the writer's notes → the margin ---------------- */

export interface PendingNote { quoteId: string; sourceId: string; text: string; start: number; end: number; quote: string }
export function unplacedNotes(): PendingNote[] {
  return (db().prepare('SELECT id, source_id, note_text, note_start, note_end, text FROM quote WHERE note_text IS NOT NULL AND note_placed_at IS NULL AND source_id IS NOT NULL AND note_start IS NOT NULL AND archived_at IS NULL').all() as
    { id: string; source_id: string; note_text: string; note_start: number; note_end: number; text: string }[]).map((r) => ({ quoteId: r.id, sourceId: r.source_id, text: r.note_text, start: r.note_start, end: r.note_end, quote: r.text }));
}
export const markNotePlaced = (quoteId: string): void => { db().prepare('UPDATE quote SET note_placed_at = ? WHERE id = ?').run(now(), quoteId); };

/* ---------------- author notes (Claude's analysis of what they love in their writing) ---------------- */

export function craftByAuthor(minCount: number): { author: string; quotes: { id: string; text: string; gloss: string | null; techniques: string[] }[] }[] {
  const rows = db().prepare("SELECT id, author, text, gloss, techniques_json FROM quote WHERE role = 'craft' AND author IS NOT NULL AND author <> '' AND archived_at IS NULL ORDER BY author, created_at").all() as { id: string; author: string; text: string; gloss: string | null; techniques_json: string }[];
  const by = new Map<string, { id: string; text: string; gloss: string | null; techniques: string[] }[]>();
  for (const r of rows) by.set(r.author, [...(by.get(r.author) ?? []), { id: r.id, text: r.text, gloss: r.gloss, techniques: JSON.parse(r.techniques_json) as string[] }]);
  return [...by].filter(([, q]) => q.length >= minCount).map(([author, quotes]) => ({ author, quotes }));
}
export function currentAuthorNote(author: string): AuthorNote | null {
  const r = db().prepare('SELECT author, note_md, quote_count, created_at FROM author_note WHERE author = ? AND current = 1').get(author) as { author: string; note_md: string; quote_count: number; created_at: string } | undefined;
  return r ? { author: r.author, noteMd: r.note_md, quoteCount: r.quote_count, createdAt: r.created_at } : null;
}
export function saveAuthorNote(author: string, noteMd: string, quoteCount: number): void {
  tx(() => {
    db().prepare('UPDATE author_note SET current = 0 WHERE author = ?').run(author);
    db().prepare('INSERT INTO author_note (id, author, note_md, quote_count, created_at, current) VALUES (?,?,?,?,?,1)').run(newId(), author, noteMd, quoteCount, now());
  });
}
export function listAuthorNotes(): AuthorNote[] {
  return (db().prepare('SELECT author, note_md, quote_count, created_at FROM author_note WHERE current = 1 ORDER BY author').all() as { author: string; note_md: string; quote_count: number; created_at: string }[])
    .map((r) => ({ author: r.author, noteMd: r.note_md, quoteCount: r.quote_count, createdAt: r.created_at }));
}

/* ---------------- the commonplace book: craft highlights grouped by technique ---------------- */

export function commonplace(opts: { author?: string; perGroup?: number } = {}): CommonplaceGroup[] {
  const per = opts.perGroup ?? 40;
  const where = ["role = 'craft'", 'archived_at IS NULL'];
  const args: string[] = [];
  if (opts.author) { where.push('author = ?'); args.push(opts.author); }
  const rows = withWorkKinds(plainAll<Parameters<typeof toQuote>[0]>(db().prepare(`SELECT ${QCOLS} FROM quote WHERE ${where.join(' AND ')} ORDER BY author, work, created_at`).all(...args)).map(toQuote));
  const groups = new Map<string, Quote[]>();
  for (const q of rows) for (const t of (q.techniques?.length ? q.techniques : ['not yet grouped'])) groups.set(t, [...(groups.get(t) ?? []), q]);
  return [...groups].map(([technique, quotes]) => ({ technique, total: quotes.length, quotes: quotes.slice(0, per) })).sort((a, b) => b.total - a.total);
}

/* ---------------- strands ---------------- */

export interface StrandInput { title: string; description: string; quoteIds: string[] }
/** Replaces the current strands with a new set; the old ones are kept (current = 0), like every other derived view. */
export function saveStrands(strands: StrandInput[]): string {
  const batch = newId();
  tx(() => {
    db().prepare('UPDATE quote_strand SET current = 0').run();
    for (const s of strands) {
      const id = newId();
      db().prepare('INSERT INTO quote_strand (id, title, description, batch_id, created_at, current) VALUES (?,?,?,?,?,1)').run(id, s.title, s.description, batch, now());
      const ins = db().prepare('INSERT OR IGNORE INTO quote_strand_member (strand_id, quote_id, rank) VALUES (?,?,?)');
      s.quoteIds.forEach((q, i) => ins.run(id, q, i));
    }
  });
  return batch;
}
export function listStrands(withQuotes = 12): QuoteStrand[] {
  const strands = db().prepare('SELECT id, title, description FROM quote_strand WHERE current = 1 ORDER BY title').all() as { id: string; title: string; description: string }[];
  return strands.map((s) => {
    const all = db().prepare(`SELECT q.role FROM quote_strand_member m JOIN quote q ON q.id = m.quote_id WHERE m.strand_id = ? AND q.archived_at IS NULL`).all(s.id) as { role: string | null }[];
    const cols = QCOLS.split(',').map((c) => `q.${c}`).join(',');
    const quotes = withWorkKinds(plainAll<Parameters<typeof toQuote>[0]>(db().prepare(`SELECT ${cols} FROM quote_strand_member m JOIN quote q ON q.id = m.quote_id WHERE m.strand_id = ? AND q.archived_at IS NULL ORDER BY m.rank LIMIT ?`).all(s.id, withQuotes)).map(toQuote));
    return { id: s.id, title: s.title, description: s.description, size: all.length, craft: all.filter((r) => r.role === 'craft').length, idea: all.filter((r) => r.role === 'idea').length, quotes };
  });
}
