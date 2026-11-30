import { useRef, useState } from 'react';
import { api } from '../../lib/api.ts';
import { useImportJobs, useInvalidateGarden } from '../../lib/hooks.ts';
import { MicButton } from '../MicButton.tsx';
import { ProjectPicker } from '../ProjectPicker.tsx';
import { JobCard } from '../../views/ImportView.tsx';
import type { QuoteCandidate } from '../../../shared/types.ts';

const TEXT_EXT = ['md', 'markdown', 'txt', 'text'];
type Picked = { file: File; path: string; folder: string };

/** Rough sizing from file size alone — highlights average about 400 characters including the export's own markup. */
export function estimate(bytes: number, files: number) {
  const highlights = Math.round(bytes / 400);
  const readingCalls = Math.ceil(highlights / 40);
  const bookPasses = Math.max(0, Math.round(files * 0.5));
  return { highlights, readingCalls, bookPasses, minutes: Math.max(1, Math.round((readingCalls * 8 + bookPasses * 90) / 60)) };
}

/**
 * Three ways in: paste quotes (Claude finds them, you review), upload files, or upload a whole folder — a Readwise export,
 * a Kindle My Clippings.txt, anything with highlights. Uploaded files are kept word for word; each highlight is then read
 * for why you kept it (the writing, or the idea) and the ideas from nonfiction are distilled into the textbook.
 */
export function AddTab() {
  return (
    <>
      <FolderUpload />
      <PasteQuotes />
      <h4 className="muted" style={{ margin: '1.6rem 0 0.4rem' }}>Reading your highlights</h4>
      <Jobs />
    </>
  );
}

function Jobs() {
  const { data } = useImportJobs();
  const recent = (data ?? []).slice(0, 4);
  if (!data) return null;
  if (recent.length === 0) return <p className="muted">Nothing running. Jobs started here show up with their progress, and can be paused.</p>;
  return <>{recent.map((j) => <JobCard key={j.id} job={j} />)}</>;
}

function FolderUpload() {
  const invalidate = useInvalidateGarden();
  const folderInput = useRef<HTMLInputElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const [files, setFiles] = useState<Picked[]>([]);
  const [label, setLabel] = useState('');
  const [sent, setSent] = useState<{ done: number; total: number; dupes: number; skipped: number; problems: string[] } | null>(null);
  const [error, setError] = useState<string | null>(null);

  function pick(list: FileList | null) {
    if (!list) return;
    const picked: Picked[] = [];
    for (const f of [...list]) {
      const rel = (f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name;
      const ext = (/\.([^.]+)$/.exec(f.name)?.[1] ?? '').toLowerCase();
      if (rel.split('/').some((p) => p.startsWith('.') ) || !TEXT_EXT.includes(ext)) continue;
      const parts = rel.split('/');
      picked.push({ file: f, path: rel, folder: parts.length >= 3 ? parts[1]! : parts.length === 2 ? parts[0]! : '' });
    }
    const root = (list[0] as File & { webkitRelativePath?: string })?.webkitRelativePath?.split('/')[0];
    setFiles(picked); setSent(null); setError(null);
    if (!label) setLabel(root ? `Quotes: ${root}` : 'Quotes');
  }

  async function start() {
    if (files.length === 0) return;
    setError(null);
    const stats = { done: 0, total: files.length, dupes: 0, skipped: 0, problems: [] as string[] };
    setSent({ ...stats });
    try {
      const { id } = await api.createImport(label.trim() || 'Quotes');
      for (const p of files) {
        try {
          const r = await api.importFile(id, { file: p.file, path: p.path, folder: p.folder, kind: 'quotes' });
          if (r.status === 'duplicate') stats.dupes += 1;
          if (r.status === 'skipped') { stats.skipped += 1; if (r.reason) stats.problems.push(`${p.path}: ${r.reason}`); }
        } catch (e) { stats.problems.push(`${p.path}: ${(e as Error).message}`); }
        stats.done += 1;
        setSent({ ...stats, problems: [...stats.problems] });
      }
      await api.runImport(id);
      setFiles([]); setSent(null); invalidate();
    } catch (e) { setError((e as Error).message); }
  }

  const bytes = files.reduce((n, f) => n + f.file.size, 0);
  const est = estimate(bytes, files.length);
  const busy = !!sent;

  return (
    <div className="card alex-paste-box">
      <h3 style={{ margin: 0 }}>Upload a folder or files of highlights</h3>
      <p className="muted" style={{ margin: 0, fontSize: '0.86rem' }}>A Readwise export (one file per book), a Kindle <em>My Clippings.txt</em>, or any markdown/text file of quotations. Each file is kept word for word; running it twice only adds what’s new.</p>
      <div className="row wrap">
        <button onClick={() => folderInput.current?.click()} disabled={busy}>Choose a folder…</button>
        <input ref={folderInput} type="file" hidden multiple {...({ webkitdirectory: '', directory: '' } as Record<string, string>)} onChange={(e) => { pick(e.target.files); e.target.value = ''; }} />
        <button className="ghost" onClick={() => fileInput.current?.click()} disabled={busy}>Choose files…</button>
        <input ref={fileInput} type="file" hidden multiple accept=".md,.markdown,.txt,.text" onChange={(e) => { pick(e.target.files); e.target.value = ''; }} />
      </div>
      {files.length > 0 && (
        <>
          <input value={label} onChange={(e) => setLabel(e.target.value)} placeholder="A name for this upload" />
          <p style={{ margin: 0 }}>
            <strong>{files.length.toLocaleString('en-GB')}</strong> file{files.length === 1 ? '' : 's'} · about <strong>{est.highlights.toLocaleString('en-GB')}</strong> highlights.
          </p>
          <ul className="muted estimate">
            <li>Claude works out what kind of writing each book is, then reads every highlight for <em>why</em> you kept it — the writing (typically fiction) or the idea (typically nonfiction), line by line. About {est.readingCalls.toLocaleString('en-GB')} short reading calls.</li>
            <li>Ideas from nonfiction are distilled into the textbook, book by book, with the quotes linked as evidence — up to ~{est.bookPasses} longer passes. This is the slow part.</li>
            <li>Your own notes under highlights go in the margin; writing you loved is grouped by technique; strands are found across everything.</li>
          </ul>
          <p className="muted" style={{ margin: 0, fontSize: '0.84rem' }}>Roughly {est.minutes}+ minutes in the background. You can pause, close the page and carry on later; nothing is deleted and each book’s pass can be undone.</p>
          <div className="row"><button onClick={() => void start()} disabled={busy}>{busy ? 'Sending…' : 'Start'}</button><button className="ghost" onClick={() => setFiles([])} disabled={busy}>Cancel</button></div>
        </>
      )}
      {sent && <p className="muted">Sending files… {sent.done} of {sent.total}{sent.dupes ? ` · ${sent.dupes} already in` : ''}{sent.skipped ? ` · ${sent.skipped} skipped` : ''}</p>}
      {sent && sent.problems.length > 0 && <p className="arg-msg-error" style={{ padding: 0, whiteSpace: 'pre-wrap' }}>{sent.problems.slice(0, 6).join('\n')}</p>}
      {error && <p className="arg-msg-error" style={{ padding: 0 }}>{error}</p>}
    </div>
  );
}

function PasteQuotes() {
  const invalidate = useInvalidateGarden();
  const [text, setText] = useState('');
  const [author, setAuthor] = useState('');
  const [work, setWork] = useState('');
  const [projectIds, setProjectIds] = useState<string[]>([]);
  const [found, setFound] = useState<{ quotes: QuoteCandidate[]; dropped: number } | null>(null);
  const [ticked, setTicked] = useState<Set<number>>(new Set());
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function find() {
    setBusy(true); setError(null); setMsg(null);
    try { const r = await api.parseQuotes(text); setFound(r); setTicked(new Set(r.quotes.map((_, i) => i))); } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }
  async function save() {
    if (!found) return;
    setBusy(true); setError(null);
    try {
      const chosen = found.quotes.filter((_, i) => ticked.has(i)).map((q) => ({ ...q, author: q.author ?? (author.trim() || null), work: q.work ?? (work.trim() || null) }));
      const r = await api.saveQuotes(chosen, projectIds);
      setMsg(`Added ${r.added} quote${r.added === 1 ? '' : 's'}${r.duplicates ? ` (${r.duplicates} already in the bank)` : ''}. They’re read for why you kept them in the background.`);
      setFound(null); setText(''); invalidate();
      void api.readHighlights().catch(() => { /* another job is running; it will pick these up */ });
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }

  return (
    <div className="card alex-paste-box" style={{ marginTop: '1rem' }}>
      <h3 style={{ margin: 0 }}>Paste quotes</h3>
      <div className="row wrap">
        <input style={{ flex: 1, minWidth: 180 }} value={author} onChange={(e) => setAuthor(e.target.value)} placeholder="Author (used when the paste doesn’t say)" />
        <input style={{ flex: 1, minWidth: 180 }} value={work} onChange={(e) => setWork(e.target.value)} placeholder="Work (optional)" />
      </div>
      <ProjectPicker value={projectIds} onChange={setProjectIds} />
      <textarea value={text} onChange={(e) => setText(e.target.value)} rows={7} placeholder="Paste a block of quotations. Claude finds each one; every quote is kept only if it appears word for word in what you pasted." />
      <div className="spread">
        <span className="muted" style={{ fontSize: '0.78rem' }}>You review before anything is saved.</span>
        <div className="row"><MicButton value={text} onChange={setText} /><button onClick={() => void find()} disabled={!text.trim() || busy}>{busy && !found ? 'Reading…' : 'Find the quotes'}</button></div>
      </div>
      {found && (
        <div>
          <p className="muted">{found.quotes.length} quote{found.quotes.length === 1 ? '' : 's'} found{found.dropped ? ` (${found.dropped} that couldn’t be found word for word in your paste were left out)` : ''}.</p>
          {found.quotes.map((q, i) => (
            <label key={i} className="quote-pick"><input type="checkbox" checked={ticked.has(i)} onChange={() => setTicked((s) => { const n = new Set(s); if (n.has(i)) n.delete(i); else n.add(i); return n; })} /><span>“{q.text}”{(q.author ?? author) && <em className="muted"> — {q.author ?? author}</em>}</span></label>
          ))}
          <button onClick={() => void save()} disabled={busy || ticked.size === 0}>Save {ticked.size} to the quote bank</button>
        </div>
      )}
      {msg && <p style={{ color: 'var(--wild)' }}>{msg}</p>}
      {error && <p className="arg-msg-error" style={{ padding: 0 }}>{error}</p>}
    </div>
  );
}
