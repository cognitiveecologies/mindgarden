import { useMemo, useRef, useState } from 'react';
import { api } from '../lib/api.ts';
import { useImportJobs, useInvalidateGarden, useProjects } from '../lib/hooks.ts';
import { PageShell } from '../components/PageShell.tsx';
import { defaultKindFor, defaultProjectFor, IMPORT_EXTENSIONS } from '../../shared/importKinds.ts';
import type { ImportJobView, ImportKindChoice } from '../../shared/types.ts';

interface PickedFile { file: File; path: string; folder: string }
const KIND_LABEL: Record<ImportKindChoice, string> = { found: 'Found — condense into the textbook', mine: 'Mine — place in my margin', quotes: 'Quotes — word-for-word bank', skip: 'Skip' };
const FOUND_BATCH = 35_000;

/** The folder a file sits in, one level down from the folder that was picked (so `vault/Tags/x.md` → "Tags"). */
function folderOf(rel: string): string { const parts = rel.split('/'); return parts.length >= 3 ? parts[1]! : ''; }
const ignored = (rel: string) => rel.split('/').some((p) => p.startsWith('.'));

export function ImportView() {
  const { data: jobs } = useImportJobs();
  const invalidate = useInvalidateGarden();
  const input = useRef<HTMLInputElement>(null);
  const [files, setFiles] = useState<PickedFile[]>([]);
  const [kinds, setKinds] = useState<Record<string, ImportKindChoice>>({});
  const { data: projects } = useProjects();
  const [folderProjects, setFolderProjects] = useState<Record<string, string>>({});
  const [label, setLabel] = useState('');
  const [upload, setUpload] = useState<{ done: number; total: number; skipped: number; dupes: number; problems: string[] } | null>(null);
  const [error, setError] = useState<string | null>(null);

  function pick(list: FileList | null) {
    if (!list) return;
    const picked: PickedFile[] = [];
    for (const f of [...list]) {
      const rel = (f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name;
      const ext = (/\.([^.]+)$/.exec(f.name)?.[1] ?? '').toLowerCase();
      if (ignored(rel) || !(IMPORT_EXTENSIONS as readonly string[]).includes(ext)) continue;
      picked.push({ file: f, path: rel, folder: folderOf(rel) });
    }
    const root = (list[0] as File & { webkitRelativePath?: string })?.webkitRelativePath?.split('/')[0];
    setFiles(picked);
    setKinds(Object.fromEntries([...new Set(picked.map((p) => p.folder))].map((fo) => [fo, defaultKindFor(fo)])));
    // A folder named after a project (say, Projects/Tide Pool Survey) is suggested for it; the whole picked folder too.
    setFolderProjects(Object.fromEntries([...new Set(picked.map((p) => p.folder))].map((fo) => [fo, defaultProjectFor(fo, projects ?? []) ?? (root ? defaultProjectFor(root, projects ?? []) : null) ?? ''])));
    if (!label && root) setLabel(root);
    setUpload(null); setError(null);
  }

  const folders = useMemo(() => {
    const m = new Map<string, { count: number; bytes: number }>();
    for (const p of files) { const c = m.get(p.folder) ?? { count: 0, bytes: 0 }; c.count += 1; c.bytes += p.file.size; m.set(p.folder, c); }
    return [...m].sort((a, b) => a[0].localeCompare(b[0], undefined, { numeric: true }));
  }, [files]);

  const estimate = useMemo(() => {
    let passes = 0; let placements = 0;
    for (const [fo, s] of folders) { const k = kinds[fo]; if (k === 'found') passes += Math.max(1, Math.ceil(s.bytes / FOUND_BATCH)); if (k === 'mine') placements += s.count; }
    return { passes, placements };
  }, [folders, kinds]);

  async function start() {
    const chosen = files.filter((p) => kinds[p.folder] && kinds[p.folder] !== 'skip');
    if (chosen.length === 0) return;
    setError(null);
    const stats = { done: 0, total: chosen.length, skipped: 0, dupes: 0, problems: [] as string[] };
    setUpload({ ...stats });
    try {
      const { id } = await api.createImport(label.trim() || 'Import');
      for (const p of chosen) {
        try {
          const r = await api.importFile(id, { file: p.file, path: p.path, folder: p.folder, kind: kinds[p.folder] as Exclude<ImportKindChoice, 'skip'>, projectId: folderProjects[p.folder] || null });
          if (r.status === 'skipped') { stats.skipped += 1; if (r.reason && !/too short/.test(r.reason)) stats.problems.push(`${p.path}: ${r.reason}`); }
          if (r.status === 'duplicate') stats.dupes += 1;
        } catch (e) { stats.problems.push(`${p.path}: ${(e as Error).message}`); }
        stats.done += 1;
        setUpload({ ...stats, problems: [...stats.problems] });
      }
      await api.runImport(id);
      setFiles([]); setUpload(null); invalidate();
    } catch (e) { setError((e as Error).message); }
  }

  const uploading = !!upload;
  return (
    <PageShell wide>
      <h1 className="hero-title">Import a pile of notes</h1>
      <p className="hero-sub">An Obsidian vault, or any folder of notes. Everything is kept word for word in Sources; what you found is condensed into the textbook, your own writing goes in the margin, and highlights go in the quote bank.</p>

      <div className="card alex-paste-box">
        <div className="row wrap">
          <button onClick={() => input.current?.click()} disabled={uploading}>Choose a folder…</button>
          <input ref={input} type="file" hidden multiple {...({ webkitdirectory: '', directory: '' } as Record<string, string>)} onChange={(e) => { pick(e.target.files); e.target.value = ''; }} />
          <span className="muted" style={{ fontSize: '0.82rem' }}>Reads .md, .txt, .docx and text PDFs. Hidden folders (like .obsidian) are skipped. Files already imported are skipped automatically.</span>
        </div>

        {files.length > 0 && (
          <>
            <input value={label} onChange={(e) => setLabel(e.target.value)} placeholder="A name for this import" />
            <table className="import-table">
              <thead><tr><th>Folder</th><th>Files</th><th>Treat as</th>{(projects?.length ?? 0) > 0 && <th title="Material from this folder is also linked to the project — it is still filed by domain like everything else">For a project</th>}</tr></thead>
              <tbody>
                {folders.map(([fo, s]) => (
                  <tr key={fo} className={kinds[fo] === 'skip' ? 'skipped' : ''}>
                    <td>{fo || '(top level)'}</td>
                    <td>{s.count} <span className="muted">· {(s.bytes / 1000).toLocaleString('en-GB', { maximumFractionDigits: 0 })}k</span></td>
                    <td><select value={kinds[fo]} onChange={(e) => setKinds((k) => ({ ...k, [fo]: e.target.value as ImportKindChoice }))}>{(Object.keys(KIND_LABEL) as ImportKindChoice[]).map((k) => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}</select></td>
                    {(projects?.length ?? 0) > 0 && (
                      <td><select value={folderProjects[fo] ?? ''} disabled={kinds[fo] === 'skip'} onChange={(e) => setFolderProjects((m) => ({ ...m, [fo]: e.target.value }))}>
                        <option value="">—</option>
                        {projects!.map((p) => <option key={p.id} value={p.id}>{p.title}</option>)}
                      </select></td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="muted" style={{ fontSize: '0.84rem', margin: 0 }}>
              That is about <strong>{estimate.passes}</strong> librarian pass{estimate.passes === 1 ? '' : 'es'} and <strong>{estimate.placements}</strong> piece{estimate.placements === 1 ? '' : 's'} of your writing to place — roughly {Math.max(1, Math.round((estimate.passes * 3 + estimate.placements * 0.7) / 5) * 5)} minutes or more, in the background. You can pause, close the page, and carry on later; each pass can be undone separately.
            </p>
            <div className="row">
              <button onClick={() => void start()} disabled={uploading || folders.every(([fo]) => kinds[fo] === 'skip')}>{uploading ? 'Sending…' : 'Start importing'}</button>
              <button className="ghost" onClick={() => setFiles([])} disabled={uploading}>Cancel</button>
            </div>
          </>
        )}
        {upload && <p className="muted">Sending files… {upload.done} of {upload.total}{upload.dupes ? ` · ${upload.dupes} already imported` : ''}{upload.skipped ? ` · ${upload.skipped} skipped` : ''}</p>}
        {upload && upload.problems.length > 0 && <p className="arg-msg-error" style={{ padding: 0, whiteSpace: 'pre-wrap' }}>{upload.problems.slice(0, 8).join('\n')}</p>}
        {error && <p className="arg-msg-error" style={{ padding: 0 }}>{error}</p>}
      </div>

      <h4 className="muted" style={{ margin: '1.6rem 0 0.4rem' }}>Imports</h4>
      {jobs && jobs.length === 0 && <p className="muted">None yet.</p>}
      {jobs?.map((j) => <JobCard key={j.id} job={j} />)}
    </PageShell>
  );
}

export function JobCard({ job }: { job: ImportJobView }) {
  const invalidate = useInvalidateGarden();
  const [open, setOpen] = useState(job.status !== 'done');
  const [busy, setBusy] = useState(false);
  const act = async (fn: () => Promise<unknown>) => { setBusy(true); try { await fn(); invalidate(); } finally { setBusy(false); } };
  const pct = job.totalSteps ? Math.round((job.doneSteps / job.totalSteps) * 100) : 0;
  const failed = job.batches.filter((b) => b.status === 'error').length;
  const resumable = job.batches.some((b) => b.status === 'pending' || b.status === 'interrupted');

  return (
    <div className="analysis-card">
      <div className="spread">
        <button className="ghost analysis-title" onClick={() => setOpen((o) => !o)}>{open ? '▾' : '▸'} <strong>{job.label}</strong> <span className="muted"> · {job.status}</span></button>
        <span className="muted" style={{ fontSize: '0.78rem' }}>{new Date(job.createdAt).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</span>
      </div>
      {job.totalSteps > 0 && <div className="meter" style={{ margin: '0.4rem 0' }}><div className="meter-bar" style={{ width: 260 }}><i style={{ width: `${pct}%` }} /></div><span>{job.doneSteps} of {job.totalSteps} batches</span></div>}
      {job.progress && <p className="muted analysis-progress">{job.status === 'running' ? '⏳ ' : ''}{job.progress}</p>}
      <div className="row wrap">
        {job.status === 'running' && <button className="ghost" disabled={busy} onClick={() => void act(() => api.pauseImport(job.id))}>Pause</button>}
        {job.status === 'paused' && resumable && <button disabled={busy} onClick={() => void act(() => api.resumeImport(job.id))}>Resume</button>}
        {job.status !== 'running' && failed > 0 && <button className="ghost" disabled={busy} onClick={() => void act(() => api.resumeImport(job.id, true))}>Retry the {failed} that failed</button>}
      </div>
      {open && (
        <ul className="batch-list">
          {job.batches.map((b) => (
            <li key={b.id} className={`batch ${b.status}`}>
              <span className="batch-status">{b.status === 'done' ? '✓' : b.status === 'running' ? '⏳' : b.status === 'error' ? '⚠' : b.status === 'interrupted' ? '⏸' : '·'}</span>
              <span><strong>{b.kind === 'found' ? 'Condense' : b.kind === 'mine' ? 'Margin' : 'Quotes'}</strong> · {b.label}{b.note && <span className="muted"> — {b.note.replace(/\s+/g, ' ').slice(0, 220)}</span>}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
