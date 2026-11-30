import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Router } from 'express';
import { z } from 'zod';
import * as googleAuth from '../lib/google.ts';
import { runExportPass, lastExportAt } from '../lib/googleExport.ts';
import type { GoogleStatus } from '../../shared/types.ts';

export const googleRouter = Router();

const DIST = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', 'dist');
/** In dev the browser is on Vite's port; once built, the server serves the client itself. */
const clientOrigin = (): string => (existsSync(DIST) ? '' : `http://localhost:${process.env.PORT ?? 7420}`);

googleRouter.get('/status', (_req, res) => {
  const status: GoogleStatus = {
    configured: googleAuth.isConfigured(), connected: googleAuth.isConnected(),
    email: googleAuth.isConnected() ? googleAuth.storedEmail() : null, lastExportAt: lastExportAt(), redirectUri: googleAuth.redirectUri(),
  };
  res.json(status);
});

googleRouter.get('/auth', (_req, res) => {
  if (!googleAuth.isConfigured()) { res.status(400).json({ error: 'Google is not configured — set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET in .env.' }); return; }
  res.redirect(googleAuth.buildAuthorizeUrl());
});

googleRouter.get('/callback', async (req, res) => {
  const parsed = z.object({ code: z.string().optional(), state: z.string().optional(), error: z.string().optional() }).safeParse(req.query);
  const origin = clientOrigin();
  if (!parsed.success || parsed.data.error || !parsed.data.code) { res.redirect(`${origin}/settings?google=error`); return; }
  if (!googleAuth.verifyState(parsed.data.state)) { res.redirect(`${origin}/settings?google=state_mismatch`); return; }
  try { await googleAuth.exchangeCodeForToken(parsed.data.code); res.redirect(`${origin}/settings?google=connected`); }
  catch (err) { console.error('[google callback]', err); res.redirect(`${origin}/settings?google=error`); }
});

googleRouter.post('/disconnect', (_req, res) => { googleAuth.disconnect(); res.status(204).end(); });

googleRouter.post('/export-now', async (_req, res, next) => {
  if (!googleAuth.isConnected()) { res.status(401).json({ error: 'Google is not connected.' }); return; }
  try { res.json(await runExportPass(true)); } catch (err) { next(err); }
});
