import express from 'express';
import { existsSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import 'dotenv/config';

import { openDb } from './db.ts';
import { interruptRunningTurns } from './garden.ts';
import { interruptRunningImports } from './imports.ts';
import { gardenRouter } from './routes/garden.ts';
import { libraryRouter } from './routes/library.ts';
import { quoteReadingRouter } from './routes/quoteReading.ts';
import { importsRouter } from './routes/imports.ts';
import { projectsRouter } from './routes/projects.ts';
import { dictationRouter } from './routes/dictation.ts';
import { googleRouter } from './routes/google.ts';
import { startNightlyGoogleExportLoop } from './lib/googleExport.ts';
import { zoteroRouter, syncAndReverify } from './routes/zotero.ts';
import { zoteroAvailable } from './lib/zoteroMirror.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');
// Deliberately NOT `PORT`: Vite owns that for the front end.
const PORT = Number(process.env.API_PORT ?? 7428);

openDb();
const interrupted = interruptRunningTurns();
if (interrupted > 0) console.log(`[garden] ${interrupted} job${interrupted === 1 ? '' : 's'} were interrupted by the restart`);
const interruptedBatches = interruptRunningImports();
if (interruptedBatches > 0) console.log(`[import] ${interruptedBatches} import batch${interruptedBatches === 1 ? '' : 'es'} were interrupted by the restart — the import is paused; resume it from the Import page`);

// Keep the Zotero mirror fresh: a cheap copy of its SQLite file, in the background, at every start.
if (zoteroAvailable()) void syncAndReverify().then((r) => console.log('error' in r ? `[zotero] ${r.error}` : `[zotero] mirrored ${r.itemCount} items`)).catch((e: Error) => console.error('[zotero]', e.message));

const app = express();
app.use(express.json({ limit: '40mb' }));

app.use('/api/import', importsRouter);
app.use('/api/dictation', dictationRouter);
app.use('/api/zotero', zoteroRouter);
app.use('/api/google', googleRouter);
app.use('/api', projectsRouter);
app.use('/api', gardenRouter);
app.use('/api', quoteReadingRouter);
app.use('/api', libraryRouter);

// In production the built client is served from the same port.
const dist = resolve(ROOT, 'dist');
if (existsSync(dist)) {
  app.use(express.static(dist));
  app.get(/^\/(?!api\/).*/, (_req, res) => res.sendFile(resolve(dist, 'index.html')));
}

app.use((err: Error, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  console.error(err);
  res.status(500).json({ error: err.message });
});

startNightlyGoogleExportLoop();

// Local only by default. Set HOST=0.0.0.0 to reach it from another device on the same network.
const HOST = process.env.HOST?.trim() || '127.0.0.1';

app.listen(PORT, HOST, () => {
  const lan = HOST === '0.0.0.0' ? Object.values(networkInterfaces()).flat().find((i) => i && i.family === 'IPv4' && !i.internal)?.address : undefined;
  console.log(`Mind Garden API on http://localhost:${PORT}${lan ? `  (network: http://${lan}:${PORT})` : ''}`);
});
