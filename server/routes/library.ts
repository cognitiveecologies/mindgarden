import { Router } from 'express';
import { z } from 'zod';
import * as sources from '../sources.ts';
import * as quotes from '../quotes.ts';
import { WORK_KINDS, type WorkKind } from '../../shared/quoteReading.ts';
import * as projects from '../projects.ts';
import { parseQuotes, MAX_PARSE_CHARS } from '../lib/quoteParse.ts';
import { claudeClient, ClaudeError } from '../agents/oneshot.ts';

/** Sources (everything given to the garden, word for word) and the quote bank. */
export const libraryRouter = Router();

libraryRouter.get('/sources', (req, res) => {
  const kind = req.query.kind === 'found' || req.query.kind === 'mine' || req.query.kind === 'quotes' ? req.query.kind : undefined;
  res.json(sources.listSources({ kind, q: typeof req.query.q === 'string' ? req.query.q : undefined, limit: 500 }));
});
libraryRouter.get('/sources/:id', (req, res) => {
  const s = sources.getSource(req.params.id);
  if (!s) { res.status(404).json({ error: 'Not found' }); return; }
  res.json({ source: s, text: sources.getSourceText(s.id) });
});

libraryRouter.get('/quotes', (req, res) => {
  const str = (k: string) => (typeof req.query[k] === 'string' && req.query[k] ? (req.query[k] as string) : undefined);
  const kind = str('kind'); const role = str('role');
  res.json(quotes.listQuotes({
    q: str('q'), author: str('author'), work: str('work'), workId: str('workId'), color: str('color'), technique: str('technique'), strand: str('strand'), entryId: str('entryId'),
    kind: (WORK_KINDS as readonly string[]).includes(kind ?? '') ? (kind as WorkKind) : undefined, role: role === 'craft' || role === 'idea' ? role : undefined,
    hasNote: req.query.hasNote === '1' || undefined, limit: Math.min(500, Number(req.query.limit) || 100), offset: Number(req.query.offset) || 0,
  }));
});
libraryRouter.get('/quotes/works', (_req, res) => res.json(quotes.listWorks()));

/** Claude finds the quotations in a paste; only text found word for word in the paste survives. The writer reviews before anything is saved. */
libraryRouter.post('/quotes/parse', async (req, res) => {
  const parsed = z.object({ text: z.string().min(1).max(MAX_PARSE_CHARS) }).safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: `Paste the quotes first (up to ${MAX_PARSE_CHARS.toLocaleString('en-GB')} characters).` }); return; }
  try { res.json(await parseQuotes(parsed.data.text, claudeClient)); }
  catch (err) { if (err instanceof ClaudeError) { res.status(502).json({ error: err.message }); return; } throw err; }
});
libraryRouter.post('/quotes/bulk', (req, res) => {
  const parsed = z.object({ quotes: z.array(z.object({ text: z.string().min(1), author: z.string().nullable().optional(), work: z.string().nullable().optional(), locator: z.string().nullable().optional() })).max(2000), projectIds: z.array(z.string()).max(20).optional() }).safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: 'Invalid quotes' }); return; }
  const r = quotes.addQuotes(parsed.data.quotes.map((q) => ({ text: q.text, author: q.author ?? null, work: q.work ?? null, locator: q.locator ?? null })));
  // Quotes saved "for a project" are linked to it by the writer's own choice.
  for (const pid of (parsed.data.projectIds ?? []).filter((id) => projects.getProject(id))) for (const id of r.ids) projects.link(pid, 'quote', id, { origin: 'writer', reason: 'Saved for this project' });
  res.status(201).json({ added: r.added, duplicates: r.duplicates });
});
libraryRouter.post('/quotes/:id/archive', (req, res) => { quotes.archiveQuote(req.params.id); res.status(204).end(); });
