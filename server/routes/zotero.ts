import { Router } from 'express';
import { DATA_DIR, getSetting, setSetting } from '../db.ts';
import { reverifyReferences } from '../garden.ts';
import { syncZoteroMirror, sourceItemCount, zoteroAvailable } from '../lib/zoteroMirror.ts';
import type { ZoteroStatus } from '../../shared/types.ts';

export const zoteroRouter = Router();
const LAST_SYNC = 'zotero.lastSyncAt';
const LAST_ERROR = 'zotero.lastError';

export async function syncAndReverify(): Promise<{ itemCount: number; checked: number; verified: number } | { error: string }> {
  const result = await syncZoteroMirror(DATA_DIR);
  setSetting(LAST_SYNC, new Date().toISOString());
  setSetting(LAST_ERROR, result.error ?? '');
  if (!result.ok) return { error: result.error ?? 'Zotero sync failed' };
  return { itemCount: result.itemCount, ...reverifyReferences() };
}

zoteroRouter.get('/status', (_req, res) => {
  const status: ZoteroStatus = { available: zoteroAvailable(), itemCount: sourceItemCount(), lastSyncAt: getSetting(LAST_SYNC), error: getSetting(LAST_ERROR) || null };
  res.json(status);
});

zoteroRouter.post('/sync', async (_req, res) => {
  const r = await syncAndReverify();
  if ('error' in r) { res.status(502).json({ error: r.error }); return; }
  res.json(r);
});
