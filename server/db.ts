import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * The only file that touches SQLite directly (`node:sqlite`, built in — no
 * native compile). Ordered, append-only migrations; never edit one that has shipped.
 */

const HERE = dirname(fileURLToPath(import.meta.url));
/** `./data` inside the repo unless MINDGARDEN_DATA points elsewhere. */
export const DATA_DIR = process.env.MINDGARDEN_DATA?.trim() ? resolve(process.env.MINDGARDEN_DATA.trim()) : resolve(HERE, '..', 'data');

let db: DatabaseSync;

export function getDb(): DatabaseSync {
  if (!db) throw new Error('Database not open. Call openDb() first.');
  return db;
}

export function openDb(file?: string): DatabaseSync {
  const path = file ?? resolve(DATA_DIR, 'mind-garden.db');
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  db = new DatabaseSync(path);
  if (path !== ':memory:') db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA synchronous = FULL');
  db.exec('PRAGMA foreign_keys = ON');
  migrate(db);
  return db;
}

export function closeDb(): void {
  if (db) { db.close(); db = undefined as unknown as DatabaseSync; }
}

const MIGRATIONS: { name: string; sql: string }[] = [
  {
    name: '001_initial',
    sql: `
      -- Everything the writer gives the garden, kept word for word forever.
      CREATE TABLE source (
        id           TEXT PRIMARY KEY,
        kind         TEXT NOT NULL CHECK (kind IN ('found','mine','quotes')),
        title        TEXT NOT NULL,
        text_md      TEXT NOT NULL,
        origin       TEXT NOT NULL DEFAULT 'paste' CHECK (origin IN ('paste','upload','vault')),
        vault_path   TEXT,
        folder       TEXT,
        content_hash TEXT NOT NULL,
        written_on   TEXT,
        import_id    TEXT,
        created_at   TEXT NOT NULL,
        archived_at  TEXT
      );
      CREATE UNIQUE INDEX idx_source_hash ON source(kind, content_hash);
      CREATE INDEX idx_source_import ON source(import_id);

      CREATE TABLE section (
        id TEXT PRIMARY KEY, parent_id TEXT REFERENCES section(id), title TEXT NOT NULL, intro_md TEXT NOT NULL DEFAULT '',
        sort_order REAL NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, archived_at TEXT
      );
      CREATE TABLE entry (
        id TEXT PRIMARY KEY, section_id TEXT NOT NULL REFERENCES section(id), title TEXT NOT NULL, body_md TEXT NOT NULL,
        authors_json TEXT NOT NULL DEFAULT '[]', concepts_json TEXT NOT NULL DEFAULT '[]', references_json TEXT NOT NULL DEFAULT '[]',
        turn_ids_json TEXT NOT NULL DEFAULT '[]',
        era_start INTEGER, era_end INTEGER, era_label TEXT, timeless INTEGER NOT NULL DEFAULT 0,
        sort_order REAL NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, archived_at TEXT
      );
      CREATE INDEX idx_entry_section ON entry(section_id);
      CREATE TABLE entry_embedding (entry_id TEXT PRIMARY KEY REFERENCES entry(id) ON DELETE CASCADE, vec BLOB NOT NULL, model TEXT NOT NULL);

      -- A paste, a reorganisation, a condensing pass: one unit of librarian work, undoable as a whole.
      CREATE TABLE turn (
        id TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK (kind IN ('paste','reorganise','condense','date','margin','weave','feature')),
        source_id TEXT REFERENCES source(id), source_label TEXT, import_id TEXT,
        status TEXT NOT NULL DEFAULT 'running' CHECK (status IN ('running','done','error')),
        progress TEXT, reply_md TEXT, error TEXT, created_at TEXT NOT NULL, finished_at TEXT
      );
      CREATE TABLE change (
        id TEXT PRIMARY KEY, turn_id TEXT, actor TEXT NOT NULL CHECK (actor IN ('writer','claude')),
        op TEXT NOT NULL, entity TEXT NOT NULL CHECK (entity IN ('section','entry')), entity_id TEXT NOT NULL,
        summary TEXT NOT NULL, before_json TEXT, after_json TEXT, created_at TEXT NOT NULL, undone_at TEXT
      );
      CREATE INDEX idx_change_turn ON change(turn_id);
      CREATE INDEX idx_change_entity ON change(entity_id);

      -- the writer's own thinking, placed beside the textbook. The words stay in source.text_md; this only points at them.
      CREATE TABLE own_entry (
        id TEXT PRIMARY KEY, section_id TEXT REFERENCES section(id), title TEXT NOT NULL, gist TEXT NOT NULL DEFAULT '',
        turn_id TEXT, created_at TEXT NOT NULL, archived_at TEXT
      );
      CREATE TABLE margin (
        id TEXT PRIMARY KEY, source_id TEXT NOT NULL REFERENCES source(id), unit_key TEXT NOT NULL,
        char_start INTEGER NOT NULL, char_end INTEGER NOT NULL,
        entry_id TEXT REFERENCES entry(id), own_entry_id TEXT REFERENCES own_entry(id), section_hint_id TEXT REFERENCES section(id),
        gist TEXT NOT NULL DEFAULT '', stance TEXT NOT NULL DEFAULT 'current' CHECK (stance IN ('current','earlier')),
        turn_id TEXT, created_at TEXT NOT NULL, archived_at TEXT
      );
      CREATE UNIQUE INDEX idx_margin_unit ON margin(source_id, unit_key);
      CREATE INDEX idx_margin_entry ON margin(entry_id);

      -- Other people's words, unparaphrased.
      CREATE TABLE quote (
        id TEXT PRIMARY KEY, text TEXT NOT NULL, author TEXT, work TEXT, locator TEXT, source_id TEXT REFERENCES source(id),
        text_hash TEXT NOT NULL UNIQUE, embedding BLOB, created_at TEXT NOT NULL, archived_at TEXT
      );
      CREATE INDEX idx_quote_author ON quote(author, work);
      CREATE TABLE quote_feature (section_id TEXT NOT NULL REFERENCES section(id), quote_id TEXT NOT NULL REFERENCES quote(id) ON DELETE CASCADE, rank INTEGER NOT NULL, PRIMARY KEY (section_id, quote_id));

      -- The Themes view: placement only (entry ids), versioned so a re-weave never loses the last one.
      CREATE TABLE view_version (id TEXT PRIMARY KEY, kind TEXT NOT NULL, structure_json TEXT NOT NULL, created_at TEXT NOT NULL, current INTEGER NOT NULL DEFAULT 0);

      -- Bulk imports (a vault, a folder of files).
      CREATE TABLE import_job (
        id TEXT PRIMARY KEY, label TEXT NOT NULL, status TEXT NOT NULL CHECK (status IN ('running','paused','done','error')),
        progress TEXT, total_steps INTEGER NOT NULL DEFAULT 0, done_steps INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, finished_at TEXT
      );
      CREATE TABLE import_batch (
        id TEXT PRIMARY KEY, import_id TEXT NOT NULL REFERENCES import_job(id), ord INTEGER NOT NULL, kind TEXT NOT NULL CHECK (kind IN ('found','mine','quotes')),
        label TEXT NOT NULL, source_ids_json TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','running','done','error','interrupted')),
        turn_id TEXT, note TEXT, finished_at TEXT
      );
      CREATE INDEX idx_batch_import ON import_batch(import_id, ord);

      CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);

      CREATE TABLE agent_session (agent_id TEXT PRIMARY KEY, session_id TEXT NOT NULL, updated_at TEXT NOT NULL);
      CREATE TABLE agent_run (
        id TEXT PRIMARY KEY, agent_id TEXT NOT NULL, session_id TEXT, credential TEXT NOT NULL, api_key_source TEXT,
        result_subtype TEXT NOT NULL, cost_usd REAL, created_at TEXT NOT NULL
      );
    `,
  },
  {
    name: '002_zotero',
    sql: `
      -- A mirror of the Zotero library's bibliographic items, used only to check whether a reference an entry cites is really in it.
      CREATE TABLE source_item (
        id TEXT PRIMARY KEY, zotero_key TEXT NOT NULL UNIQUE, citekey TEXT NOT NULL UNIQUE, item_type TEXT NOT NULL,
        title TEXT NOT NULL DEFAULT '', creators_summary TEXT NOT NULL DEFAULT '', year TEXT, updated_at TEXT NOT NULL
      );
    `,
  },
  {
    name: '003_projects',
    sql: `
      -- the writer's projects: a layer of links over the one textbook, never a separate pile.
      CREATE TABLE project (
        id TEXT PRIMARY KEY, title TEXT NOT NULL,
        brief_md TEXT NOT NULL DEFAULT '',
        summary_md TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','resting','done')),
        sort_order REAL NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, archived_at TEXT
      );
      -- A tag on raw material: research FOR a project, or writing ABOUT the project itself.
      CREATE TABLE source_project (
        source_id TEXT NOT NULL REFERENCES source(id), project_id TEXT NOT NULL REFERENCES project(id),
        role TEXT NOT NULL CHECK (role IN ('for','about')), created_at TEXT NOT NULL, archived_at TEXT,
        PRIMARY KEY (source_id, project_id)
      );
      -- The layer itself. A dismissed link is kept (that is how the garden knows not to suggest it again).
      CREATE TABLE project_link (
        id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES project(id),
        target TEXT NOT NULL CHECK (target IN ('entry','own_entry','margin','quote')), target_id TEXT NOT NULL,
        origin TEXT NOT NULL CHECK (origin IN ('writer','source','garden')),
        status TEXT NOT NULL CHECK (status IN ('suggested','confirmed','dismissed')),
        reason TEXT, strength TEXT CHECK (strength IN ('core','related')),
        turn_id TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, archived_at TEXT
      );
      CREATE UNIQUE INDEX idx_project_link ON project_link(project_id, target, target_id);
      CREATE INDEX idx_project_link_target ON project_link(target, target_id);
      CREATE INDEX idx_project_link_turn ON project_link(turn_id);
      CREATE TABLE project_embedding (project_id TEXT PRIMARY KEY REFERENCES project(id) ON DELETE CASCADE, vec BLOB NOT NULL, profile_hash TEXT NOT NULL, model TEXT NOT NULL);

      -- A linking pass is a turn of its own ('link'). SQLite cannot alter a CHECK, so the table is rebuilt; nothing references it.
      CREATE TABLE turn_new (
        id TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK (kind IN ('paste','reorganise','condense','date','margin','weave','feature','link')),
        source_id TEXT REFERENCES source(id), source_label TEXT, import_id TEXT,
        status TEXT NOT NULL DEFAULT 'running' CHECK (status IN ('running','done','error')),
        progress TEXT, reply_md TEXT, error TEXT, created_at TEXT NOT NULL, finished_at TEXT
      );
      INSERT INTO turn_new (id, kind, source_id, source_label, import_id, status, progress, reply_md, error, created_at, finished_at)
        SELECT id, kind, source_id, source_label, import_id, status, progress, reply_md, error, created_at, finished_at FROM turn;
      DROP TABLE turn;
      ALTER TABLE turn_new RENAME TO turn;
    `,
  },
  {
    name: '004_project_seen',
    sql: `
      -- What the garden has already judged for a project (and did not link), against which version of the writer's description.
      -- Derived: it only stops the same items being asked about again and again until the description changes.
      CREATE TABLE project_seen (
        project_id TEXT NOT NULL REFERENCES project(id), target TEXT NOT NULL, target_id TEXT NOT NULL, basis_hash TEXT NOT NULL, seen_at TEXT NOT NULL,
        PRIMARY KEY (project_id, target, target_id)
      );
    `,
  },
  {
    name: '005_quote_reading',
    sql: `
      -- Reading a highlight: what the work is, why the highlight was kept, and what the writer wrote under it.
      ALTER TABLE quote ADD COLUMN work_id TEXT;
      ALTER TABLE quote ADD COLUMN role TEXT;
      ALTER TABLE quote ADD COLUMN role_source TEXT NOT NULL DEFAULT 'default';
      ALTER TABLE quote ADD COLUMN techniques_json TEXT NOT NULL DEFAULT '[]';
      ALTER TABLE quote ADD COLUMN concepts_json TEXT NOT NULL DEFAULT '[]';
      ALTER TABLE quote ADD COLUMN gloss TEXT;
      ALTER TABLE quote ADD COLUMN color TEXT;
      ALTER TABLE quote ADD COLUMN note_text TEXT;
      ALTER TABLE quote ADD COLUMN note_start INTEGER;
      ALTER TABLE quote ADD COLUMN note_end INTEGER;
      ALTER TABLE quote ADD COLUMN read_at TEXT;
      ALTER TABLE quote ADD COLUMN distilled_at TEXT;
      ALTER TABLE quote ADD COLUMN distilled_turn TEXT;
      ALTER TABLE quote ADD COLUMN note_placed_at TEXT;
      CREATE INDEX idx_quote_work ON quote(work_id);
      CREATE INDEX idx_quote_role ON quote(role);

      -- A book / article. author is '' when unknown (so the unique index works).
      CREATE TABLE work (
        id TEXT PRIMARY KEY, title TEXT NOT NULL, author TEXT NOT NULL DEFAULT '', category TEXT,
        kind TEXT CHECK (kind IN ('fiction','nonfiction','poetry','hybrid','other')), kind_source TEXT CHECK (kind_source IN ('claude','writer')),
        genre TEXT, year TEXT, reason TEXT, created_at TEXT NOT NULL
      );
      CREATE UNIQUE INDEX idx_work_title_author ON work(title, author);

      -- Highlights linked as evidence to the textbook entries distilled from them.
      CREATE TABLE quote_entry (
        quote_id TEXT NOT NULL REFERENCES quote(id), entry_id TEXT NOT NULL REFERENCES entry(id), turn_id TEXT, created_at TEXT NOT NULL, archived_at TEXT,
        PRIMARY KEY (quote_id, entry_id)
      );
      CREATE INDEX idx_quote_entry_turn ON quote_entry(turn_id);

      -- "What you seem to love in their writing" — Claude's analysis of an author's craft highlights; versioned.
      CREATE TABLE author_note (id TEXT PRIMARY KEY, author TEXT NOT NULL, note_md TEXT NOT NULL, quote_count INTEGER NOT NULL, created_at TEXT NOT NULL, current INTEGER NOT NULL DEFAULT 1);
      CREATE INDEX idx_author_note ON author_note(author, current);

      -- Strands that run across everything highlighted. Membership is computed by code; Claude only names them. Versioned.
      CREATE TABLE quote_strand (id TEXT PRIMARY KEY, title TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', batch_id TEXT NOT NULL, created_at TEXT NOT NULL, current INTEGER NOT NULL DEFAULT 1);
      CREATE TABLE quote_strand_member (strand_id TEXT NOT NULL REFERENCES quote_strand(id), quote_id TEXT NOT NULL REFERENCES quote(id), rank INTEGER NOT NULL, PRIMARY KEY (strand_id, quote_id));
      CREATE INDEX idx_strand_quote ON quote_strand_member(quote_id);

      -- Quote pipeline steps reuse the import job's batches (kind stays 'quotes').
      ALTER TABLE import_batch ADD COLUMN step TEXT;
    `,
  },
];

/** Applies every migration not yet applied (or only up to and including `upTo` — for testing a migration against older data). */
export function migrate(database: DatabaseSync, upTo?: string): void {
  database.exec('CREATE TABLE IF NOT EXISTS migrations (name TEXT PRIMARY KEY, applied_at TEXT NOT NULL)');
  const applied = new Set(database.prepare('SELECT name FROM migrations').all().map((r) => (r as { name: string }).name));
  const last = upTo ? MIGRATIONS.findIndex((m) => m.name === upTo) : MIGRATIONS.length - 1;
  for (const m of MIGRATIONS.slice(0, last + 1)) {
    if (applied.has(m.name)) continue;
    database.exec('BEGIN');
    try {
      database.exec(m.sql);
      database.prepare('INSERT INTO migrations (name, applied_at) VALUES (?, ?)').run(m.name, new Date().toISOString());
      database.exec('COMMIT');
    } catch (err) { database.exec('ROLLBACK'); throw err; }
  }
}

export function plain<T>(row: unknown): T { return { ...(row as object) } as T; }
export function plainAll<T>(rows: unknown[]): T[] { return rows.map((r) => plain<T>(r)); }

let txDepth = 0;
/** Reentrant: `node:sqlite` has no savepoints, so an inner `tx()` just runs inline inside the outer transaction. */
export function tx<T>(fn: () => T): T {
  const database = getDb();
  if (txDepth > 0) return fn();
  txDepth += 1;
  database.exec('BEGIN');
  try { const r = fn(); database.exec('COMMIT'); return r; }
  catch (err) { database.exec('ROLLBACK'); throw err; }
  finally { txDepth -= 1; }
}

export const newId = (): string => crypto.randomUUID();
export const now = (): string => new Date().toISOString();

export function packEmbedding(vector: Float32Array): Uint8Array { return new Uint8Array(vector.buffer.slice(0) as ArrayBuffer); }
export function unpackEmbedding(blob: Uint8Array): Float32Array {
  const copy = new Uint8Array(blob.byteLength);
  copy.set(blob);
  return new Float32Array(copy.buffer);
}

/** Settings are small key/value strings. */
export function getSetting(key: string): string | null {
  const r = getDb().prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined;
  return r?.value ?? null;
}
export function setSetting(key: string, value: string): void {
  getDb().prepare('INSERT INTO settings (key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value);
}
