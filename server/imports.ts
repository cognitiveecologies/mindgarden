import { getDb, plain, plainAll, newId, now } from './db.ts';
import type { ImportBatchView, ImportJobView, SourceKind } from '../shared/types.ts';

/** Bulk imports (a vault, a folder of files): the job, and its batches — each batch one unit of Claude work that can be re-run on its own. */

const db = () => getDb();

interface JobRow { id: string; label: string; status: ImportJobView['status']; progress: string | null; total_steps: number; done_steps: number; created_at: string; finished_at: string | null }
interface BatchRow { id: string; import_id: string; ord: number; kind: SourceKind; label: string; source_ids_json: string; status: ImportBatchView['status']; turn_id: string | null; note: string | null; step: string | null }

const toBatch = (r: BatchRow): ImportBatchView => ({ id: r.id, ord: r.ord, kind: r.kind, label: r.label, status: r.status, turnId: r.turn_id, note: r.note, step: r.step, fileCount: (JSON.parse(r.source_ids_json) as string[]).length });

export function createJob(label: string): string {
  const id = newId();
  db().prepare("INSERT INTO import_job (id, label, status, progress, created_at) VALUES (?,?,'paused','Uploading files…',?)").run(id, label, now());
  return id;
}

export function getJob(id: string): ImportJobView | null {
  const j = db().prepare('SELECT * FROM import_job WHERE id = ?').get(id);
  if (!j) return null;
  const row = plain<JobRow>(j);
  const batches = plainAll<BatchRow>(db().prepare('SELECT * FROM import_batch WHERE import_id = ? ORDER BY ord').all(id)).map(toBatch);
  return { id: row.id, label: row.label, status: row.status, progress: row.progress, totalSteps: row.total_steps, doneSteps: row.done_steps, createdAt: row.created_at, finishedAt: row.finished_at, batches };
}

export function listJobs(): ImportJobView[] {
  return (db().prepare('SELECT id FROM import_job ORDER BY created_at DESC LIMIT 20').all() as { id: string }[]).map((r) => getJob(r.id)!);
}

export const setJob = (id: string, patch: { status?: ImportJobView['status']; progress?: string | null; totalSteps?: number; doneSteps?: number }): void => {
  const cur = plain<JobRow>(db().prepare('SELECT * FROM import_job WHERE id = ?').get(id));
  db().prepare('UPDATE import_job SET status=?, progress=?, total_steps=?, done_steps=?, finished_at=? WHERE id=?').run(
    patch.status ?? cur.status, patch.progress === undefined ? cur.progress : patch.progress, patch.totalSteps ?? cur.total_steps, patch.doneSteps ?? cur.done_steps,
    (patch.status === 'done' || patch.status === 'error') ? now() : cur.finished_at, id);
};

export function addBatch(importId: string, b: { ord: number; kind: SourceKind; label: string; sourceIds: string[]; step?: string }): string {
  const id = newId();
  db().prepare('INSERT INTO import_batch (id, import_id, ord, kind, label, source_ids_json, step) VALUES (?,?,?,?,?,?,?)').run(id, importId, b.ord, b.kind, b.label, JSON.stringify(b.sourceIds), b.step ?? null);
  return id;
}

export const batchSourceIds = (batchId: string): string[] => JSON.parse((db().prepare('SELECT source_ids_json FROM import_batch WHERE id = ?').get(batchId) as { source_ids_json: string }).source_ids_json) as string[];

export function pendingBatches(importId: string): { id: string; ord: number; kind: SourceKind; label: string; sourceIds: string[]; step: string | null }[] {
  return plainAll<BatchRow>(db().prepare("SELECT * FROM import_batch WHERE import_id = ? AND status IN ('pending','interrupted') ORDER BY ord").all(importId))
    .map((r) => ({ id: r.id, ord: r.ord, kind: r.kind, label: r.label, sourceIds: JSON.parse(r.source_ids_json) as string[], step: r.step }));
}

export const setBatch = (id: string, status: ImportBatchView['status'], extra: { turnId?: string | null; note?: string | null } = {}): void => {
  db().prepare('UPDATE import_batch SET status=?, turn_id=COALESCE(?, turn_id), note=COALESCE(?, note), finished_at=? WHERE id=?')
    .run(status, extra.turnId ?? null, extra.note ?? null, status === 'done' || status === 'error' ? now() : null, id);
};

export const clearBatches = (importId: string): void => { db().prepare('DELETE FROM import_batch WHERE import_id = ? AND status = ?').run(importId, 'pending'); };

/** At startup: a batch that was mid-run when the app stopped is marked interrupted, and its job paused so it can be resumed. */
export function interruptRunningImports(): number {
  const b = db().prepare("UPDATE import_batch SET status='interrupted', note='Interrupted — the app restarted while this was running. Resuming runs it again.' WHERE status='running'").run();
  db().prepare("UPDATE import_job SET status='paused', progress='Paused — the app restarted. Resume to carry on.' WHERE status='running'").run();
  return Number(b.changes);
}

export const jobStatus = (id: string): ImportJobView['status'] | null => (db().prepare('SELECT status FROM import_job WHERE id = ?').get(id) as { status: ImportJobView['status'] } | undefined)?.status ?? null;

/** The sources behind an import batch's turn (ids only; a long source's slice marker is dropped). */
export function sourceIdsForTurn(turnId: string): string[] {
  const r = db().prepare('SELECT source_ids_json FROM import_batch WHERE turn_id = ?').get(turnId) as { source_ids_json: string } | undefined;
  return r ? [...new Set((JSON.parse(r.source_ids_json) as string[]).map((ref) => ref.split('@')[0]!))] : [];
}
