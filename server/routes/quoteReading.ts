import { Router } from 'express';
import { z } from 'zod';
import * as store from '../quoteStore.ts';
import * as imports from '../imports.ts';
import * as runner from '../lib/importRunner.ts';
import { forcePipeline } from '../lib/quotePipeline.ts';
import { TECHNIQUES, WORK_KINDS, type WorkKind } from '../../shared/quoteReading.ts';

/** How the writer's highlights are read: books and their kinds, the writing they loved, strands, evidence under entries, and their overrides. */
export const quoteReadingRouter = Router();

quoteReadingRouter.get('/works', (_req, res) => { store.backfillWorks(); res.json(store.listWorks()); });
quoteReadingRouter.get('/quotes/techniques', (_req, res) => res.json(TECHNIQUES));

/** The commonplace book: highlights kept for the writing, grouped by what they do well — optionally one author's. */
quoteReadingRouter.get('/commonplace', (req, res) => {
  const author = typeof req.query.author === 'string' && req.query.author ? req.query.author : undefined;
  res.json({ groups: store.commonplace({ author }), notes: store.listAuthorNotes() });
});
quoteReadingRouter.get('/strands', (_req, res) => res.json(store.listStrands()));
quoteReadingRouter.get('/evidence', (_req, res) => res.json(store.evidenceCounts()));
quoteReadingRouter.get('/entries/:id/evidence', (req, res) => res.json(store.quotesOfEntry(req.params.id)));

/** The writer flips one highlight between "the writing" and "the idea". It sticks — a later reading never changes it. */
quoteReadingRouter.post('/quotes/:id/role', (req, res) => {
  const parsed = z.object({ role: z.enum(['craft', 'idea']) }).safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: 'Invalid role' }); return; }
  store.setRoleByWriter(req.params.id, parsed.data.role);
  res.status(204).end();
});

/** The writer sets a book's kind (their word wins over Claude's). Its highlights are read again (theirs kept) and, if it feeds the textbook, distilled. */
quoteReadingRouter.post('/works/:id/kind', (req, res) => {
  const parsed = z.object({ kind: z.enum(WORK_KINDS) }).safeParse(req.body);
  if (!parsed.success || !store.getWork(req.params.id)) { res.status(400).json({ error: 'Invalid kind' }); return; }
  store.setWorkKind(req.params.id, parsed.data.kind as WorkKind, 'writer');
  store.markWorkUnread(req.params.id);
  // Saved either way; if another job is running, the highlights are simply read again the next time the pipeline runs.
  res.status(202).json({ job: runner.anyRunning() ? null : startPipelineJob(`Re-reading “${store.getWork(req.params.id)!.title}”`), queued: runner.anyRunning() });
});

/** Read (and distil, place, group) whatever is still undone among the highlights already in the bank. */
quoteReadingRouter.post('/quotes/read', (_req, res) => {
  if (runner.anyRunning()) { res.status(409).json({ error: 'A job is already running — follow it under Add. Highlights it hasn’t reached yet will be read by it.' }); return; }
  res.status(202).json(startPipelineJob('Reading your highlights'));
});

function startPipelineJob(label: string) {
  const id = imports.createJob(label);
  forcePipeline(id);
  runner.start(id);
  return imports.getJob(id);
}
