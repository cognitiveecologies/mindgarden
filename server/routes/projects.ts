import { Router, type Response } from 'express';
import { z } from 'zod';
import * as garden from '../garden.ts';
import * as margins from '../margins.ts';
import * as quotes from '../quotes.ts';
import * as sources from '../sources.ts';
import * as projects from '../projects.ts';
import { backfillSource, startBackRead, startSummary } from '../lib/projectLinker.ts';
import { buildTextbookMarkdown } from '../lib/export.ts';
import { projectSubtree } from '../../shared/projectView.ts';
import type { ProjectBook } from '../../shared/types.ts';

/** Projects: a layer of links over the one textbook, and each project's mini textbook. */
export const projectsRouter = Router();

function handle(res: Response, fn: () => unknown, status = 200): void {
  try {
    const out = fn();
    if (out === undefined) res.status(204).end(); else res.status(status).json(out);
  } catch (err) {
    if (err instanceof projects.ProjectError) { res.status(400).json({ error: err.message }); return; }
    throw err;
  }
}

/** A project's mini textbook: the textbook's own entries, notes, ideas and quotes that are linked to it — never copies. */
export function projectBook(id: string): ProjectBook | null {
  const project = projects.getProject(id);
  if (!project) return null;
  const links = projects.linksFor(id);
  const live = new Set(garden.listEntries().map((e) => e.id));
  const ids = (target: string) => new Set(links.filter((l) => l.target === target).map((l) => l.targetId));
  const noteIds = ids('margin'); const ownIds = ids('own_entry');
  return {
    project,
    links,
    entryIds: links.filter((l) => l.target === 'entry' && live.has(l.targetId)).map((l) => l.targetId),
    notes: margins.listMargins().filter((n) => noteIds.has(n.id)),
    own: margins.listOwnEntries().filter((o) => ownIds.has(o.id)),
    quotes: quotes.getQuotes([...ids('quote')]),
    sources: projects.sourcesOfProject(id),
  };
}

projectsRouter.get('/projects', (_req, res) => res.json(projects.summaries()));
projectsRouter.get('/projects/archived', (_req, res) => res.json(projects.listProjects(true).filter((p) => p.archivedAt)));

projectsRouter.post('/projects', (req, res) => {
  const parsed = z.object({ title: z.string().min(1).max(160), briefMd: z.string().max(20_000).optional() }).safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: 'A project needs a name.' }); return; }
  handle(res, () => {
    const p = projects.createProject(parsed.data);
    // With something to go on, the garden reads itself for the new project straight away.
    const backRead = p.briefMd.trim() && garden.listEntries().length > 0 ? startBackRead(p.id) : null;
    return { project: p, backRead };
  }, 201);
});

projectsRouter.get('/projects/:id/book', (req, res) => {
  const book = projectBook(req.params.id);
  if (!book) { res.status(404).json({ error: 'Not found' }); return; }
  res.json(book);
});

projectsRouter.patch('/projects/:id', (req, res) => {
  const parsed = z.object({ title: z.string().min(1).max(160).optional(), briefMd: z.string().max(20_000).optional(), status: z.enum(['active', 'resting', 'done']).optional() }).safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: 'Invalid project' }); return; }
  handle(res, () => projects.updateProject(req.params.id, parsed.data));
});
projectsRouter.post('/projects/:id/archive', (req, res) => handle(res, () => { projects.archiveProject(req.params.id); return undefined; }));
projectsRouter.post('/projects/:id/restore', (req, res) => handle(res, () => { projects.restoreProject(req.params.id); return undefined; }));

/** "Read the garden for this project": the garden suggests what belongs, across everything already in it. */
projectsRouter.post('/projects/:id/backread', (req, res) => handle(res, () => startBackRead(req.params.id), 202));

/** Summarise their notes about the project again (after adding more, or if a run was interrupted), then read the garden with it. */
projectsRouter.post('/projects/:id/summarise', (req, res) => handle(res, () => {
  if (projects.sourcesOfProject(req.params.id, 'about').length === 0) throw new projects.ProjectError('There are no notes about this project to summarise yet — add some from the Add page (My own writing → “This is about the project itself”).');
  return startSummary(req.params.id);
}, 202));

/** The writer links something by hand (always confirmed — and the only way back for a link they once dismissed). */
projectsRouter.post('/projects/:id/links', (req, res) => {
  const parsed = z.object({ target: z.enum(['entry', 'own_entry', 'margin', 'quote']), targetId: z.string().min(1) }).safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: 'Invalid link' }); return; }
  handle(res, () => {
    if (!projects.getProject(req.params.id)) throw new projects.ProjectError('No such project.');
    projects.link(req.params.id, parsed.data.target, parsed.data.targetId, { origin: 'writer', reason: 'Linked by you' });
    return undefined;
  });
});
projectsRouter.post('/project-links/:id/keep', (req, res) => handle(res, () => projects.keep(req.params.id)));
projectsRouter.post('/project-links/:id/dismiss', (req, res) => handle(res, () => projects.dismiss(req.params.id)));

/** Tags on a source. Adding one links everything already in the garden that came from it (an undoable turn). */
projectsRouter.get('/source-tags', (_req, res) => res.json(projects.allSourceTags()));
projectsRouter.post('/sources/:id/projects', (req, res) => {
  const parsed = z.object({ projectId: z.string(), role: z.enum(['for', 'about']).default('for'), on: z.boolean() }).safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: 'Invalid tag' }); return; }
  handle(res, () => {
    const src = sources.getSource(req.params.id);
    if (!src) throw new projects.ProjectError('No such source.');
    if (!parsed.data.on) { projects.untagSource(src.id, parsed.data.projectId); return { linked: 0, turn: null }; }
    projects.tagSource(src.id, parsed.data.projectId, src.kind === 'mine' ? parsed.data.role : 'for');
    return backfillSource(src.id, parsed.data.projectId);
  });
});

projectsRouter.get('/projects/:id/export.md', (req, res) => {
  const book = projectBook(req.params.id);
  if (!book) { res.status(404).json({ error: 'Not found' }); return; }
  const ids = new Set(book.entryIds);
  const entries = garden.listEntries().filter((e) => ids.has(e.id));
  const sections = projectSubtree(garden.listSections(), entries);
  const md = buildTextbookMarkdown(sections, entries).replace(/^# The Mind Garden/, `# ${book.project.title}\n\n*A project in the Mind Garden — the entries linked to it, in the textbook's own order.*${book.project.briefMd.trim() ? `\n\n${book.project.briefMd.trim()}` : ''}`);
  res.setHeader('Content-Type', 'text/markdown; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${book.project.title.replace(/[^\w\- ]+/g, '').trim() || 'Project'}.md"`);
  res.send(md);
});
