import { DatabaseSync } from 'node:sqlite';
import { copyFileSync, existsSync, mkdirSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { getDb, newId, now, tx } from '../db.ts';

/**
 * Reads Zotero's library from a copy of its SQLite file — never the live one, which Zotero keeps open — so it works
 * whether or not Zotero is running. It keeps only what the garden needs: title,
 * authors, year and a generated citekey for each bibliographic item, so a reference an entry cites can be checked
 * against the library (`referenceMatch.ts`). No citation formatting, attachments or full text.
 */

/** Optional: the Zotero data folder (the one holding zotero.sqlite). No default — unset means Zotero is off. */
const ZOTERO_DIR = process.env.ZOTERO_DIR?.trim() || null;
const ZOTERO_DB = ZOTERO_DIR ? join(ZOTERO_DIR, 'zotero.sqlite') : null;
const NON_BIBLIOGRAPHIC_TYPES = new Set(['note', 'attachment', 'annotation']);

interface ZoteroItemRow { itemID: number; key: string; typeName: string }
interface FieldRow { itemID: number; fieldName: string; value: string }
interface CreatorRow { itemID: number; creatorType: string; firstName: string | null; lastName: string | null; fieldMode: number; orderIndex: number }

export const zoteroAvailable = (): boolean => ZOTERO_DB !== null && existsSync(ZOTERO_DB);

function slugForKey(s: string): string {
  return s.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '');
}
function extractYear(value: string | undefined): string | null {
  const m = value ? /\b(\d{4})\b/.exec(value) : null;
  return m ? m[1]! : null;
}

export interface MirrorResult { ok: boolean; itemCount: number; error: string | null }

export async function syncZoteroMirror(dataDir: string): Promise<MirrorResult> {
  if (!ZOTERO_DB) return { ok: false, itemCount: 0, error: 'Zotero is not set up. Set ZOTERO_DIR in .env to turn it on.' };
  if (!existsSync(ZOTERO_DB)) return { ok: false, itemCount: 0, error: `Zotero library not found at ${ZOTERO_DB}` };
  const copyPath = resolve(dataDir, 'zotero-source-copy.sqlite');
  mkdirSync(dataDir, { recursive: true });
  try { copyFileSync(ZOTERO_DB, copyPath); } catch (err) { return { ok: false, itemCount: 0, error: `Couldn't copy Zotero's library: ${(err as Error).message}` }; }

  const zdb = new DatabaseSync(copyPath, { readOnly: true });
  try {
    const items = (zdb.prepare(`
      SELECT i.itemID, i.key, it.typeName FROM items i JOIN itemTypesCombined it ON it.itemTypeID = i.itemTypeID
      WHERE i.itemID NOT IN (SELECT itemID FROM itemAttachments) AND i.itemID NOT IN (SELECT itemID FROM itemNotes) AND i.itemID NOT IN (SELECT itemID FROM itemAnnotations)
      ORDER BY i.itemID`).all() as unknown as ZoteroItemRow[]).filter((i) => !NON_BIBLIOGRAPHIC_TYPES.has(i.typeName));
    const fieldRows = zdb.prepare(`
      SELECT id.itemID, f.fieldName, idv.value FROM itemData id JOIN fieldsCombined f ON f.fieldID = id.fieldID JOIN itemDataValues idv ON idv.valueID = id.valueID
      WHERE f.fieldName IN ('title','date')`).all() as unknown as FieldRow[];
    const creatorRows = zdb.prepare(`
      SELECT ic.itemID, ct.creatorType, c.firstName, c.lastName, c.fieldMode, ic.orderIndex FROM itemCreators ic
      JOIN creators c ON c.creatorID = ic.creatorID JOIN creatorTypes ct ON ct.creatorTypeID = ic.creatorTypeID ORDER BY ic.itemID, ic.orderIndex`).all() as unknown as CreatorRow[];

    const fields = new Map<number, Map<string, string>>();
    for (const r of fieldRows) { const m = fields.get(r.itemID) ?? new Map<string, string>(); m.set(r.fieldName, r.value); fields.set(r.itemID, m); }
    const creators = new Map<number, CreatorRow[]>();
    for (const r of creatorRows) creators.set(r.itemID, [...(creators.get(r.itemID) ?? []), r]);

    // Citekeys are generated (surname+year, disambiguated) in itemID order, so existing keys stay put as the library grows.
    const used = new Set<string>();
    const built = items.map((item) => {
      const f = fields.get(item.itemID) ?? new Map<string, string>();
      const title = f.get('title') ?? '(untitled)';
      const cs = creators.get(item.itemID) ?? [];
      const hasAuthor = cs.some((c) => c.creatorType === 'author');
      const surnames = cs.filter((c) => (hasAuthor ? c.creatorType === 'author' : true)).map((c) => c.lastName || c.firstName || '').filter(Boolean);
      const year = extractYear(f.get('date'));
      const base = (slugForKey(surnames[0] || title.split(/\s+/)[0] || 'item') + (year ?? '')) || `item${item.itemID}`;
      let citekey = base; let n = 0;
      while (used.has(citekey)) { n += 1; citekey = `${base}${String.fromCharCode(96 + n)}`; }
      used.add(citekey);
      const summary = surnames.length === 0 ? '' : surnames.length === 1 ? surnames[0]! : surnames.length === 2 ? `${surnames[0]} and ${surnames[1]}` : `${surnames[0]} et al.`;
      return { zoteroKey: item.key, citekey, itemType: item.typeName, title, summary, year };
    });

    tx(() => {
      const db = getDb();
      const live = new Set(built.map((b) => b.zoteroKey));
      for (const r of db.prepare('SELECT zotero_key FROM source_item').all() as { zotero_key: string }[]) if (!live.has(r.zotero_key)) db.prepare('DELETE FROM source_item WHERE zotero_key = ?').run(r.zotero_key);
      // Citekeys are unique, so they are cleared first in case two items swapped keys between syncs.
      db.prepare("UPDATE source_item SET citekey = 'tmp-' || id").run();
      const upsert = db.prepare(`INSERT INTO source_item (id, zotero_key, citekey, item_type, title, creators_summary, year, updated_at) VALUES (?,?,?,?,?,?,?,?)
        ON CONFLICT(zotero_key) DO UPDATE SET citekey = excluded.citekey, item_type = excluded.item_type, title = excluded.title, creators_summary = excluded.creators_summary, year = excluded.year, updated_at = excluded.updated_at`);
      for (const b of built) upsert.run(newId(), b.zoteroKey, b.citekey, b.itemType, b.title, b.summary, b.year, now());
    });
    return { ok: true, itemCount: built.length, error: null };
  } catch (err) {
    return { ok: false, itemCount: 0, error: (err as Error).message };
  } finally { zdb.close(); }
}

export const sourceItemCount = (): number => (getDb().prepare('SELECT COUNT(*) AS n FROM source_item').get() as { n: number }).n;
