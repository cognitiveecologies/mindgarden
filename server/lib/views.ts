import { z } from 'zod';
import * as garden from '../garden.ts';
import { getDb, newId, now, tx } from '../db.ts';
import * as margins from '../margins.ts';
import { claudeClient, type AiClient } from '../agents/oneshot.ts';
import type { GardenEntry, ThemesStructure, ThemeVersion } from '../../shared/types.ts';

/**
 * The textbook's three ways of reading:
 *  - **Domains** — the section tree itself (nothing to compute).
 *  - **Chronological** — by when the *idea* happened (`era_start`), grouped into periods. Pure code.
 *  - **Themes** — threads that run across domains. Claude (opus) proposes them; like the Living Doc it
 *    only *places*: `applyThemes` keeps only entry ids that exist, so the view can never show text that
 *    isn't in the textbook. Each result is versioned, so a re-weave never loses the last one.
 */

/* ---------------- chronological ---------------- */

export interface Period { key: string; title: string; entryIds: string[] }

const PERIODS: { key: string; title: string; upTo: number }[] = [
  { key: 'antiquity', title: 'Antiquity (to 500)', upTo: 500 },
  { key: 'medieval', title: 'Medieval (500–1400)', upTo: 1400 },
  { key: 'early-modern', title: 'Early modern (1400–1700)', upTo: 1700 },
  { key: 'c18', title: 'The 18th century', upTo: 1800 },
  { key: 'c19', title: 'The 19th century', upTo: 1900 },
  { key: 'c20a', title: 'The early 20th century (1900–1950)', upTo: 1950 },
  { key: 'c20b', title: 'The later 20th century (1950–2000)', upTo: 2000 },
  { key: 'c21', title: 'The 21st century', upTo: Infinity },
];

/** Entries in the order the ideas happened, grouped into periods; undated and timeless ones at the end. Years are negative for BCE. */
export function chronological(entries: GardenEntry[]): Period[] {
  const dated = entries.filter((e) => !e.timeless && e.eraStart !== null).sort((a, b) => a.eraStart! - b.eraStart! || (a.eraEnd ?? a.eraStart!) - (b.eraEnd ?? b.eraStart!) || a.title.localeCompare(b.title));
  const out: Period[] = [];
  for (const p of PERIODS) out.push({ key: p.key, title: p.title, entryIds: [] });
  for (const e of dated) {
    const i = PERIODS.findIndex((p) => e.eraStart! < p.upTo);
    out[i]!.entryIds.push(e.id);
  }
  const timeless = entries.filter((e) => e.timeless).map((e) => e.id);
  const undated = entries.filter((e) => !e.timeless && e.eraStart === null).map((e) => e.id);
  return [...out, { key: 'timeless', title: 'Timeless', entryIds: timeless }, { key: 'undated', title: 'Not yet dated', entryIds: undated }].filter((p) => p.entryIds.length > 0);
}

/* ---------------- themes ---------------- */

const themesSchema = z.object({ threads: z.array(z.object({ title: z.string(), intro: z.string(), entries: z.array(z.string()), ownIdeas: z.array(z.string()).nullish() })) });
export type ThemesAnswer = z.infer<typeof themesSchema>;

export function applyThemes(answer: ThemesAnswer, ids: { entries: Map<string, string>; own: Map<string, string> }): ThemesStructure {
  const threads: ThemesStructure['threads'] = [];
  for (const t of answer.threads) {
    const entryIds = [...new Set(t.entries.map((e) => ids.entries.get(e)).filter((x): x is string => !!x))];
    const ownEntryIds = [...new Set((t.ownIdeas ?? []).map((e) => ids.own.get(e)).filter((x): x is string => !!x))];
    if (!t.title.trim() || entryIds.length + ownEntryIds.length < 2) continue; // a thread needs at least two things in conversation
    threads.push({ id: newId(), title: t.title.trim(), intro: t.intro.trim(), entryIds, ownEntryIds });
  }
  return { threads };
}

const WEAVE_SYSTEM = `You are weaving the THEMES view of a textbook of the writer's mind. The textbook is organised by domain (Biology, Literary theory…). The Themes view reorganises the same entries by the THREADS that run across domains: recurring ideas, tensions and questions that connect entries which sit far apart in the domain tree. For each thread write a short title and a 2–4 sentence introduction that frames the conversation between its entries (what they share, where they pull apart) — describing only what the entries themselves say, never adding claims of your own. Choose 8–20 threads that are genuinely cross-cutting; each should contain at least two entries, ideally from different domains. An entry can belong to several threads, and not every entry has to be in one. Reply with ONLY JSON: {"threads":[{"title":"…","intro":"…","entries":["e12","e40"],"ownIdeas":["o3"]}]}, using only the ids shown.`;

export async function weaveThemes(opts: { ai?: AiClient; progress?: (s: string) => void } = {}): Promise<{ threads: number }> {
  const ai = opts.ai ?? claudeClient;
  const entries = garden.listEntries();
  if (entries.length < 4) throw new Error('There are not enough entries yet to find themes across them.');
  const sections = garden.listSections();
  const own = margins.listOwnEntries();
  const ids = { entries: new Map<string, string>(), own: new Map<string, string>() };
  const lines = entries.map((e, i) => { ids.entries.set(`e${i + 1}`, e.id); return `e${i + 1} [${garden.sectionPath(e.sectionId, sections)}] ${e.title}${e.authors.length ? ` (${e.authors.slice(0, 3).join(', ')})` : ''} — ${e.bodyMd.replace(/\s+/g, ' ').slice(0, 170)}`; });
  const ownLines = own.map((o, i) => { ids.own.set(`o${i + 1}`, o.id); return `o${i + 1} (their own idea) ${o.title} — ${o.gist}`; });
  opts.progress?.(`Weaving themes across ${entries.length} entries…`);
  const answer = await ai.json(`${lines.join('\n')}\n${ownLines.length ? `\nHer own ideas:\n${ownLines.join('\n')}` : ''}\n\nReply with ONLY the JSON.`, themesSchema, { model: 'opus', system: WEAVE_SYSTEM });
  const structure = applyThemes(answer, ids);
  if (structure.threads.length === 0) throw new Error('Claude did not find any usable themes — try again.');
  saveThemes(structure);
  return { threads: structure.threads.length };
}

export function saveThemes(structure: ThemesStructure): void {
  tx(() => {
    getDb().prepare("UPDATE view_version SET current = 0 WHERE kind = 'themes'").run();
    getDb().prepare("INSERT INTO view_version (id, kind, structure_json, created_at, current) VALUES (?, 'themes', ?, ?, 1)").run(newId(), JSON.stringify(structure), now());
  });
}

export function currentThemes(): { structure: ThemesStructure; createdAt: string } | null {
  const r = getDb().prepare("SELECT structure_json, created_at FROM view_version WHERE kind = 'themes' AND current = 1").get() as { structure_json: string; created_at: string } | undefined;
  return r ? { structure: JSON.parse(r.structure_json) as ThemesStructure, createdAt: r.created_at } : null;
}

/* ---------------- dating the undated ---------------- */

const dateSchema = z.object({ entries: z.array(z.object({ id: z.string(), start: z.number().int().nullish(), end: z.number().int().nullish(), label: z.string().nullish(), timeless: z.boolean().nullish() })) });
const DATE_SYSTEM = `You date the IDEAS in a textbook entry, for a chronological view: for each entry, give the year the idea happened or was first proposed (negative for BCE), an end year if it spans a period, and a short era label ("Classical Athens", "Romanticism", "1950s cybernetics"). Use what the entry says, or common knowledge of when the thinker or work lived. If an entry is not about any period (a mathematical fact, a timeless technique), set timeless true. If you genuinely cannot tell, leave start null. Reply with ONLY JSON: {"entries":[{"id":"e1","start":1781,"end":null,"label":"Enlightenment","timeless":false}]}.`;

export async function dateUndated(turnId: string, opts: { ai?: AiClient; progress?: (s: string) => void } = {}): Promise<{ dated: number; left: number }> {
  const ai = opts.ai ?? claudeClient;
  const todo = garden.listEntries().filter((e) => !e.timeless && e.eraStart === null);
  let dated = 0;
  for (let i = 0; i < todo.length; i += 40) {
    const group = todo.slice(i, i + 40);
    opts.progress?.(`Dating entries… (${Math.min(i + 40, todo.length)} of ${todo.length})`);
    const ids = new Map(group.map((e, n) => [`e${n + 1}`, e.id]));
    const prompt = group.map((e, n) => `e${n + 1}: ${e.title}${e.authors.length ? ` (${e.authors.join(', ')})` : ''} — ${e.bodyMd.replace(/\s+/g, ' ').slice(0, 300)}`).join('\n');
    const answer = await ai.json(`${prompt}\n\nReply with ONLY the JSON.`, dateSchema, { model: 'sonnet', system: DATE_SYSTEM });
    for (const a of answer.entries) {
      const id = ids.get(a.id);
      if (!id) continue;
      if (a.timeless) { garden.updateEntry(id, { era: { timeless: true } }, { actor: 'claude', turnId }); dated += 1; }
      else if (typeof a.start === 'number') { garden.updateEntry(id, { era: { start: a.start, end: a.end ?? a.start, label: a.label ?? null } }, { actor: 'claude', turnId }); dated += 1; }
    }
  }
  return { dated, left: todo.length - dated };
}

/** Every weave ever made, newest first — a re-weave never loses the last one. */
export function themeVersions(): ThemeVersion[] {
  return (getDb().prepare("SELECT id, structure_json, created_at, current FROM view_version WHERE kind = 'themes' ORDER BY created_at DESC").all() as { id: string; structure_json: string; created_at: string; current: number }[])
    .map((r) => ({ id: r.id, createdAt: r.created_at, threads: (JSON.parse(r.structure_json) as ThemesStructure).threads.length, current: !!r.current }));
}

/** Makes an older weave the one shown. Nothing is copied or lost: it is only which version is current. */
export function restoreThemes(id: string): void {
  tx(() => {
    const exists = getDb().prepare("SELECT 1 FROM view_version WHERE id = ? AND kind = 'themes'").get(id);
    if (!exists) throw new Error('No such weave.');
    getDb().prepare("UPDATE view_version SET current = 0 WHERE kind = 'themes'").run();
    getDb().prepare('UPDATE view_version SET current = 1 WHERE id = ?').run(id);
  });
}
