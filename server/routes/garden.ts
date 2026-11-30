import express, { Router, type Response } from 'express';
import { z } from 'zod';
import * as garden from '../garden.ts';
import * as sources from '../sources.ts';
import * as margins from '../margins.ts';
import * as quotes from '../quotes.ts';
import * as qstore from '../quoteStore.ts';
import * as imports from '../imports.ts';
import * as projects from '../projects.ts';
import { startPaste, startReorganise, startCondense, startTask, tagNew, PasteError } from '../lib/gardenJobs.ts';
import { startSummary } from '../lib/projectLinker.ts';
import { startPlacement } from '../lib/marginPlacer.ts';
import { ensureEntryEmbeddings, searchEntries } from '../lib/gardenSearch.ts';
import { importForGarden, IngestError } from '../lib/docIngest.ts';
import { importGoogleDoc } from '../lib/googleDocImport.ts';
import { chronological, currentThemes, weaveThemes, dateUndated, themeVersions, restoreThemes } from '../lib/views.ts';
import { featureSections } from '../lib/quoteFeature.ts';
import { buildTextbookMarkdown } from '../lib/export.ts';
import { lastRunStatus } from '../agents/runtime.ts';
import { getSetting, setSetting } from '../db.ts';
import { deepgramKey } from './dictation.ts';

/** The garden: the textbook, the librarian that fills it, the margin, and the three ways of reading it. */
export const gardenRouter = Router();

function handle(res: Response, fn: () => unknown, status = 200): void {
  try {
    const out = fn();
    if (out === undefined) res.status(204).end(); else res.status(status).json(out);
  } catch (err) {
    if (err instanceof garden.GardenError || err instanceof PasteError || err instanceof projects.ProjectError) { res.status(400).json({ error: err.message }); return; }
    throw err;
  }
}

const reembed = (id: string) => { void ensureEntryEmbeddings(undefined, [id]).catch((e: Error) => console.error('[garden embeddings]', e.message)); };

gardenRouter.get('/health', (_req, res) => res.json({ claude: lastRunStatus(), dictationConfigured: deepgramKey() !== null }));

gardenRouter.get('/garden', (_req, res) => res.json({ ...garden.getTextbook(), projectsByEntry: projects.projectsByEntry() }));
gardenRouter.get('/garden/archived', (_req, res) => res.json({ sections: garden.listArchivedSections(), entries: garden.listArchivedEntries() }));

/** The writer's column: their notes beside entries, their own ideas, and what has no home yet. */
gardenRouter.get('/margins', (_req, res) => res.json({ notes: margins.listMargins(), own: margins.listOwnEntries() }));
gardenRouter.post('/margins/:id/archive', (req, res) => handle(res, () => { margins.archiveMargin(req.params.id); return undefined; }));
gardenRouter.post('/margins/:id/move', (req, res) => {
  const parsed = z.object({ entryId: z.string().nullable() }).safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: 'Invalid move' }); return; }
  handle(res, () => { margins.moveMargin(req.params.id, parsed.data.entryId); return undefined; });
});

gardenRouter.get('/featured', (_req, res) => res.json(Object.fromEntries(quotes.featuredForSections())));

/* ---- the three views ---- */

gardenRouter.get('/views/chronological', (_req, res) => res.json(chronological(garden.listEntries())));
gardenRouter.get('/views/themes', (_req, res) => res.json(currentThemes()));
gardenRouter.get('/views/themes/versions', (_req, res) => res.json(themeVersions()));
gardenRouter.post('/views/themes/:id/restore', (req, res) => {
  try { restoreThemes(req.params.id); res.status(204).end(); } catch (e) { res.status(404).json({ error: (e as Error).message }); }
});

/* ---- adding material ---- */

const projectFields = { projectIds: z.array(z.string()).max(20).optional(), role: z.enum(['for', 'about']).optional() };
const addBody = z.object({ text: z.string().max(400_000), label: z.string().max(200).nullable().optional(), writtenOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(), kind: z.enum(['found', 'mine']).default('found'), ...projectFields });
type ProjectChoice = { projectIds?: string[]; role?: 'for' | 'about' };

/** Projects arrive on the query string of an upload as `projects=a,b&role=about`. */
const projectQuery = (q: Record<string, unknown>): ProjectChoice => ({
  projectIds: typeof q.projects === 'string' && q.projects ? q.projects.split(',').filter((id) => projects.getProject(id)) : undefined,
  role: q.role === 'about' ? 'about' : 'for',
});

function addText(kind: 'found' | 'mine', text: string, label: string | null | undefined, writtenOn: string | null | undefined, choice: ProjectChoice = {}) {
  const projectIds = (choice.projectIds ?? []).filter((id) => projects.getProject(id));
  // Only their own writing can be *about* a project; anything they found is research *for* one.
  const role = kind === 'mine' && choice.role === 'about' ? 'about' : 'for';
  if (kind === 'found') return startPaste({ text, label, writtenOn, projectIds, role });
  const clean = text.replace(/\r\n?/g, '\n').trim();
  if (!clean) throw new PasteError('Paste some text first.');
  const title = label?.trim() || `My writing ${new Date().toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}`;
  const { source } = sources.createSource({ kind: 'mine', title, textMd: clean, origin: 'paste', writtenOn: writtenOn ?? null });
  tagNew(source.id, projectIds, role);
  const turn = startPlacement(source.id).turn;
  // Writing about a project becomes what the garden knows the project to be: summarise it, then read the garden with it.
  if (role === 'about') for (const id of projectIds) startSummary(id);
  return turn;
}

gardenRouter.post('/pastes', (req, res) => {
  const parsed = addBody.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: 'Paste some text first.' }); return; }
  handle(res, () => addText(parsed.data.kind, parsed.data.text, parsed.data.label, parsed.data.writtenOn, parsed.data), 202);
});

/** A Google Doc by link, read through the connected Google account; then it is filed exactly like a paste. */
gardenRouter.post('/pastes/google', async (req, res) => {
  const parsed = z.object({ link: z.string().min(10).max(500), kind: z.enum(['found', 'mine']).default('found'), writtenOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(), ...projectFields }).safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: 'Paste a Google Docs link.' }); return; }
  try {
    const doc = await importGoogleDoc(parsed.data.link);
    res.status(202).json(addText(parsed.data.kind, doc.textMd, doc.title, parsed.data.writtenOn, parsed.data));
  } catch (err) {
    if (err instanceof IngestError || err instanceof PasteError) { res.status(400).json({ error: err.message }); return; }
    throw err;
  }
});

/** A file instead of pasted text — Word, markdown, text, captions or a text PDF. One file per request; the page loops. */
gardenRouter.post('/pastes/upload', express.raw({ type: '*/*', limit: '60mb' }), async (req, res) => {
  const filename = typeof req.query.filename === 'string' ? req.query.filename : '';
  const kind = req.query.kind === 'mine' ? 'mine' : 'found';
  const writtenOn = typeof req.query.writtenOn === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.writtenOn) ? req.query.writtenOn : null;
  if (!filename || !Buffer.isBuffer(req.body) || req.body.length === 0) { res.status(400).json({ error: 'No file received.' }); return; }
  try {
    const imported = await importForGarden(req.body, filename);
    res.status(202).json(addText(kind, imported.textMd, imported.title, writtenOn, projectQuery(req.query)));
  } catch (err) {
    if (err instanceof IngestError || err instanceof PasteError) { res.status(400).json({ error: err.message }); return; }
    throw err;
  }
});

/** Place (or re-place) one of the writer's own writings beside the textbook — only passages not already in the margin are placed. */
gardenRouter.post('/sources/:id/place', (req, res) => {
  const src = sources.getSource(req.params.id);
  if (!src || src.kind !== 'mine') { res.status(404).json({ error: 'That is not one of your own writings.' }); return; }
  handle(res, () => startPlacement(src.id).turn, 202);
});

/* ---- whole-textbook jobs ---- */

gardenRouter.post('/reorganise', (_req, res) => handle(res, () => startReorganise(), 202));
gardenRouter.post('/condense', (_req, res) => handle(res, () => startCondense(), 202));
gardenRouter.post('/weave', (_req, res) => handle(res, () => startTask('weave', 'Weaving themes', async (progress) => {
  const r = await weaveThemes({ progress });
  return `Found ${r.threads} theme${r.threads === 1 ? '' : 's'} running across the textbook.`;
}).turn, 202));
gardenRouter.post('/date', (_req, res) => handle(res, () => {
  const t = startTask('date', 'Dating entries', async (progress) => {
    const r = await dateUndated(t.turn.id, { progress });
    return `Dated ${r.dated} entr${r.dated === 1 ? 'y' : 'ies'}${r.left ? `; ${r.left} could not be dated` : ''}.`;
  });
  return t.turn;
}, 202));
gardenRouter.post('/feature', (_req, res) => handle(res, () => startTask('feature', 'Featured quotes', async (progress) => {
  const r = await featureSections({ progress });
  return `Chose ${r.featured} quote${r.featured === 1 ? '' : 's'} across ${r.sections} section${r.sections === 1 ? '' : 's'}.`;
}).turn, 202));

gardenRouter.get('/turns/:id', (req, res) => {
  const turn = garden.getTurn(req.params.id);
  if (!turn) { res.status(404).json({ error: 'Not found' }); return; }
  res.json({ turn, changes: garden.listChanges(turn.id) });
});
/** The sources behind a turn — one pasted source, or the files of an import batch. */
gardenRouter.get('/turns/:id/sources', (req, res) => {
  const turn = garden.getTurn(req.params.id);
  if (!turn) { res.status(404).json({ error: 'Not found' }); return; }
  const ids = turn.sourceId ? [turn.sourceId] : imports.sourceIdsForTurn(turn.id);
  res.json(ids.map((id) => sources.getSource(id)).filter(Boolean));
});
gardenRouter.post('/turns/:id/undo', (req, res) => handle(res, () => {
  const turn = garden.getTurn(req.params.id);
  // The project links a turn made (or inherited) go with it.
  if (turn?.kind === 'link') return { archived: projects.undoLinkTurn(turn.id) };
  if (turn?.kind === 'margin') { projects.undoLinkTurn(turn.id); return { archived: margins.undoPlacementTurn(turn.id) }; }
  const out = garden.undoTurn(req.params.id);
  qstore.archiveLinksOfTurn(req.params.id); // highlights linked as evidence by that turn are freed to be distilled again
  projects.undoLinkTurn(req.params.id);
  for (const id of garden.entriesTouchedBy(out.undoTurnId)) reembed(id);
  return out;
}));

/* ---- manual editing (The writer's own edits: logged, never refused for shrinking their own text) ---- */

gardenRouter.post('/sections', (req, res) => {
  const parsed = z.object({ parentId: z.string().nullable().optional(), title: z.string().min(1).max(120), introMd: z.string().optional() }).safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: 'A section needs a title.' }); return; }
  handle(res, () => garden.createSection({ parentId: parsed.data.parentId ?? null, title: parsed.data.title, introMd: parsed.data.introMd }, garden.writerCtx()), 201);
});
gardenRouter.patch('/sections/:id', (req, res) => {
  const parsed = z.object({ title: z.string().min(1).max(120).optional(), introMd: z.string().optional() }).safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: 'Invalid section' }); return; }
  handle(res, () => garden.updateSection(req.params.id, parsed.data, garden.writerCtx()));
});
gardenRouter.post('/sections/:id/move', (req, res) => {
  const parsed = z.object({ parentId: z.string().nullable(), index: z.number().int().min(0).optional() }).safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: 'Invalid move' }); return; }
  handle(res, () => garden.moveSection(req.params.id, parsed.data.parentId, parsed.data.index, garden.writerCtx()));
});
gardenRouter.post('/sections/:id/archive', (req, res) => handle(res, () => { garden.archiveSection(req.params.id, garden.writerCtx()); return undefined; }));
gardenRouter.post('/sections/:id/restore', (req, res) => handle(res, () => { garden.restoreSection(req.params.id, garden.writerCtx()); return undefined; }));

gardenRouter.patch('/entries/:id', (req, res) => {
  const parsed = z.object({
    title: z.string().min(1).max(200).optional(), bodyMd: z.string().optional(), authors: z.array(z.string()).optional(), concepts: z.array(z.string()).optional(),
    era: z.object({ start: z.number().int().nullable().optional(), end: z.number().int().nullable().optional(), label: z.string().nullable().optional(), timeless: z.boolean().optional() }).optional(),
  }).safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: 'Invalid entry' }); return; }
  handle(res, () => { const e = garden.updateEntry(req.params.id, { ...parsed.data, allowShrink: true }, garden.writerCtx()); reembed(e.id); return e; });
});
gardenRouter.post('/entries/:id/move', (req, res) => {
  const parsed = z.object({ sectionId: z.string(), index: z.number().int().min(0).optional() }).safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: 'Invalid move' }); return; }
  handle(res, () => garden.moveEntry(req.params.id, parsed.data.sectionId, parsed.data.index, garden.writerCtx()));
});
gardenRouter.post('/entries/:id/archive', (req, res) => handle(res, () => { garden.archiveEntry(req.params.id, garden.writerCtx()); return undefined; }));
gardenRouter.post('/entries/:id/restore', (req, res) => handle(res, () => { garden.restoreEntry(req.params.id, garden.writerCtx()); reembed(req.params.id); return undefined; }));

/* ---- search, export, settings ---- */

gardenRouter.get('/search', async (req, res) => {
  const q = typeof req.query.q === 'string' ? req.query.q : '';
  try { res.json(await searchEntries(q, 12)); } catch (err) { res.status(502).json({ error: (err as Error).message }); }
});

gardenRouter.get('/export.md', (_req, res) => {
  res.setHeader('Content-Type', 'text/markdown; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="Mind Garden.md"');
  res.send(buildTextbookMarkdown(garden.listSections(), garden.listEntries()));
});

gardenRouter.get('/settings', (_req, res) => res.json({ interests: getSetting('interests') ?? '', budget: garden.getBudget() }));
gardenRouter.put('/settings', (req, res) => {
  const parsed = z.object({ interests: z.string().max(4000).optional(), budget: z.number().int().min(5_000).max(1_000_000).optional() }).safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: 'Invalid settings' }); return; }
  if (parsed.data.interests !== undefined) setSetting('interests', parsed.data.interests.trim());
  if (parsed.data.budget !== undefined) setSetting('budget', String(parsed.data.budget));
  res.json({ interests: getSetting('interests') ?? '', budget: garden.getBudget() });
});
