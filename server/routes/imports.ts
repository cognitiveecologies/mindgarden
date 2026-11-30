import express, { Router } from 'express';
import { z } from 'zod';
import * as imports from '../imports.ts';
import * as runner from '../lib/importRunner.ts';
import { setLight } from '../lib/quotePipeline.ts';

/** Bulk import: create a job, upload files one at a time, plan the batches, run / pause / resume. */
export const importsRouter = Router();

importsRouter.get('/', (_req, res) => res.json(imports.listJobs()));
importsRouter.get('/:id', (req, res) => {
  const j = imports.getJob(req.params.id);
  if (!j) { res.status(404).json({ error: 'Not found' }); return; }
  res.json(j);
});

importsRouter.post('/', (req, res) => {
  const parsed = z.object({ label: z.string().min(1).max(200) }).safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: 'Give the import a name.' }); return; }
  res.status(201).json({ id: imports.createJob(parsed.data.label) });
});

/** One file's bytes, with where it came from and what the writer chose it to be. */
importsRouter.post('/:id/file', express.raw({ type: '*/*', limit: '60mb' }), async (req, res) => {
  if (!imports.getJob(req.params.id)) { res.status(404).json({ error: 'Not found' }); return; }
  const q = z.object({ path: z.string().min(1), folder: z.string().default(''), kind: z.enum(['found', 'mine', 'quotes']), lastModified: z.coerce.number().default(0), projects: z.string().optional() }).safeParse(req.query);
  if (!q.success || !Buffer.isBuffer(req.body)) { res.status(400).json({ error: 'No file received.' }); return; }
  try { res.json(await runner.ingestFile(req.params.id, { ...q.data, projectIds: q.data.projects ? q.data.projects.split(',').filter(Boolean) : [], buffer: req.body })); }
  catch (err) { res.status(500).json({ error: (err as Error).message }); }
});

/** Once every file is up: group them into batches and start. */
importsRouter.post('/:id/run', (req, res) => {
  if (!imports.getJob(req.params.id)) { res.status(404).json({ error: 'Not found' }); return; }
  const n = runner.buildPlan(req.params.id);
  if (n === 0) { imports.setJob(req.params.id, { status: 'done', progress: 'Nothing new to import — everything in that folder is already in the garden.' }); res.json(imports.getJob(req.params.id)); return; }
  if (req.query.light === '1') setLight(req.params.id); // chunked imports leave the once-only steps (strands, featured quotes, author notes) for the end
  runner.start(req.params.id);
  res.status(202).json(imports.getJob(req.params.id));
});
importsRouter.post('/:id/pause', (req, res) => { runner.pause(req.params.id); res.json(imports.getJob(req.params.id)); });
importsRouter.post('/:id/resume', (req, res) => {
  if (!imports.getJob(req.params.id)) { res.status(404).json({ error: 'Not found' }); return; }
  runner.resume(req.params.id, req.body?.retryFailed === true);
  res.status(202).json(imports.getJob(req.params.id));
});
