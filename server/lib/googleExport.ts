import { google, type Auth, type docs_v1 } from 'googleapis';
import { getSetting, setSetting, getDb } from '../db.ts';
import * as garden from '../garden.ts';
import * as googleAuth from './google.ts';
import type { GardenEntry, GardenSection } from '../../shared/types.ts';
import { eraText } from '../../shared/era.ts';

/**
 * The garden as a Google Doc: a dated snapshot of the whole textbook (domains as headings, entries beneath, with thinkers and
 * sources) — a human-readable backup in the writer's own Drive. Each run makes a *fresh*
 * dated doc rather than overwriting one, so nothing is ever replaced. It runs once a night after 2am and only if the textbook
 * has changed since the last export; "Export now" in Settings runs the same pass.
 */

export interface DocPlan { text: string; paragraphs: { start: number; end: number; style: 'TITLE' | 'HEADING_1' | 'HEADING_2' | 'HEADING_3' | 'HEADING_4' }[] }

/** Pure: the text to insert, and which paragraphs of it are headings (Docs API indexes start at 1). */
export function buildDocPlan(sections: GardenSection[], entries: GardenEntry[], date: string): DocPlan {
  let text = '';
  const paragraphs: DocPlan['paragraphs'] = [];
  const add = (line: string, style?: DocPlan['paragraphs'][number]['style']) => {
    const start = 1 + text.length;
    text += `${line}\n`;
    if (style) paragraphs.push({ start, end: start + line.length, style });
  };
  add(`The Mind Garden — ${date}`, 'TITLE');
  add('');
  const kids = new Map<string | null, GardenSection[]>();
  for (const s of sections) kids.set(s.parentId, [...(kids.get(s.parentId) ?? []), s]);
  const walk = (s: GardenSection, depth: number) => {
    add(s.title, depth === 0 ? 'HEADING_1' : depth === 1 ? 'HEADING_2' : 'HEADING_3');
    if (s.introMd.trim()) add(s.introMd.trim());
    for (const e of entries.filter((x) => x.sectionId === s.id)) {
      add(e.title, depth === 0 ? 'HEADING_2' : depth === 1 ? 'HEADING_3' : 'HEADING_4');
      add(e.bodyMd.trim());
      add(`${eraText(e)}${e.authors.length ? ` · Thinkers: ${e.authors.join(', ')}` : ''}`);
      for (const r of e.references) add(`Source: ${r.text}`);
      add('');
    }
    for (const c of kids.get(s.id) ?? []) walk(c, depth + 1);
  };
  for (const r of kids.get(null) ?? []) walk(r, 0);
  return { text: text.replace(/\n$/, ''), paragraphs };
}

export async function createGardenDoc(auth: Auth.OAuth2Client, date: string): Promise<{ documentId: string; url: string }> {
  const plan = buildDocPlan(garden.listSections(), garden.listEntries(), date);
  const docs = google.docs({ version: 'v1', auth });
  const { data } = await docs.documents.create({ requestBody: { title: `Mind Garden — ${date}` } });
  const documentId = data.documentId;
  if (!documentId) throw new Error('Google did not return a document id for the new export doc.');
  const requests: docs_v1.Schema$Request[] = [
    { insertText: { location: { index: 1 }, text: plan.text } },
    ...plan.paragraphs.map((p) => ({ updateParagraphStyle: { range: { startIndex: p.start, endIndex: p.end }, paragraphStyle: { namedStyleType: p.style }, fields: 'namedStyleType' } })),
  ];
  await docs.documents.batchUpdate({ documentId, requestBody: { requests } });
  return { documentId, url: `https://docs.google.com/document/d/${documentId}/edit` };
}

const LAST_EXPORT_AT = 'google_export_last_export_at';
const LAST_EXPORT_STAMP = 'google_export_last_stamp';
const LAST_RUN_DATE = 'google_export_last_run_date';
export const lastExportAt = (): string | null => getSetting(LAST_EXPORT_AT);

/** The newest change to the textbook — an export is skipped if nothing changed since the last one. */
function textbookStamp(): string {
  const r = getDb().prepare('SELECT MAX(t) AS t FROM (SELECT MAX(updated_at) AS t FROM entry UNION ALL SELECT MAX(updated_at) FROM section)').get() as { t: string | null };
  return r.t ?? '';
}

export async function runExportPass(force = false): Promise<{ exported: boolean; url: string | null }> {
  const auth = googleAuth.getAuthClient();
  if (!auth) return { exported: false, url: null };
  const stamp = textbookStamp();
  if (!stamp || (!force && getSetting(LAST_EXPORT_STAMP) === stamp)) return { exported: false, url: null };
  const doc = await createGardenDoc(auth, new Date().toISOString().slice(0, 10));
  setSetting(LAST_EXPORT_STAMP, stamp);
  setSetting(LAST_EXPORT_AT, new Date().toISOString());
  return { exported: true, url: doc.url };
}

async function maybeRunNightly(): Promise<void> {
  if (!googleAuth.isConnected()) return;
  const now = new Date();
  if (now.getHours() < 2) return;
  const today = now.toISOString().slice(0, 10);
  if (getSetting(LAST_RUN_DATE) === today) return;
  await runExportPass();
  setSetting(LAST_RUN_DATE, today);
}

/** Checked every 30 minutes; only actually exports once per night, after 2am, and only if the textbook changed. */
export function startNightlyGoogleExportLoop(): void {
  const run = () => void maybeRunNightly().catch((err: Error) => console.error('[google export]', err.message));
  run();
  setInterval(run, 30 * 60 * 1000);
}
