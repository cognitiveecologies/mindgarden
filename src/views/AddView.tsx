import { useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../lib/api.ts';
import { useGarden, useInvalidateGarden } from '../lib/hooks.ts';
import { PageShell } from '../components/PageShell.tsx';
import { Markdown } from '../components/Markdown.tsx';
import { MicButton } from '../components/MicButton.tsx';
import { ProjectPicker } from '../components/ProjectPicker.tsx';
import type { GardenTurn, QuoteCandidate } from '../../shared/types.ts';

const MAX = 150_000;
type Mode = 'found' | 'mine' | 'quotes';
const MODES: { id: Mode; label: string; blurb: string }[] = [
  { id: 'found', label: 'Something I found', blurb: 'An AI answer, an article, someone else’s ideas. The librarian condenses it and files it into the textbook by domain.' },
  { id: 'mine', label: 'My own writing', blurb: 'Your essays and reflections. They go in the margin, beside the entries they respond to — or beside the section, as an idea of your own.' },
  { id: 'quotes', label: 'Quotes', blurb: 'Words from an author, kept exactly as written in the quote bank. Only the most relevant appear in the textbook.' },
];

export function AddView() {
  const { data: garden } = useGarden();
  const [mode, setMode] = useState<Mode>('found');
  // Arriving from a project page ("Add material for this project") preselects it.
  const [params] = useSearchParams();
  const [projectIds, setProjectIds] = useState<string[]>(() => (params.get('project') ? [params.get('project')!] : []));
  return (
    <PageShell wide>
      <h1 className="hero-title">Add to the garden</h1>
      <div className="mode-cards">
        {MODES.map((m) => <button key={m.id} className={`mode-card${mode === m.id ? ' on' : ''}`} onClick={() => setMode(m.id)}><strong>{m.label}</strong><span>{m.blurb}</span></button>)}
      </div>
      {mode === 'quotes' ? <AddQuotes projectIds={projectIds} setProjectIds={setProjectIds} /> : <AddText key={mode} kind={mode} projectIds={projectIds} setProjectIds={setProjectIds} />}
      <h4 className="muted" style={{ margin: '1.6rem 0 0.4rem' }}>What the librarian has done</h4>
      {(garden?.turns.length ?? 0) === 0 && <p className="muted">Nothing yet.</p>}
      {garden?.turns.map((t) => <TurnCard key={t.id} turn={t} />)}
    </PageShell>
  );
}

interface ProjectProps { projectIds: string[]; setProjectIds: (ids: string[]) => void }

function AddText({ kind, projectIds, setProjectIds }: { kind: 'found' | 'mine' } & ProjectProps) {
  const invalidate = useInvalidateGarden();
  const [about, setAbout] = useState(false);
  const choice = { projectIds, role: kind === 'mine' && about ? 'about' as const : 'for' as const };
  const [text, setText] = useState('');
  const [label, setLabel] = useState('');
  const [writtenOn, setWrittenOn] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const date = writtenOn || null;

  const [link, setLink] = useState('');
  async function addLink() {
    if (!link.trim() || sending) return;
    setSending(true); setError(null);
    try { await api.pasteGoogle(link.trim(), kind, date, choice); setLink(''); invalidate(); }
    catch (e) { setError((e as Error).message); } finally { setSending(false); }
  }

  async function add() {
    if (!text.trim() || sending) return;
    setSending(true); setError(null);
    try { await api.paste(text, label.trim() || null, kind, date, choice); setText(''); setLabel(''); invalidate(); }
    catch (e) { setError((e as Error).message); } finally { setSending(false); }
  }
  /** Each file is its own job (filed one after another), so a failure on one doesn't stop the rest. */
  async function upload(files: FileList | File[]) {
    const list = [...files];
    if (list.length === 0 || sending) return;
    setSending(true); setError(null);
    const problems: string[] = [];
    for (const f of list) { try { await api.uploadFile(f, kind, date, choice); invalidate(); } catch (e) { problems.push(`${f.name}: ${(e as Error).message}`); } }
    if (problems.length) setError(problems.join('\n'));
    setSending(false);
  }

  return (
    <div
      className={`card alex-paste-box${dragOver ? ' drag-over' : ''}`}
      onDragOver={(e) => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); setDragOver(true); } }}
      onDragLeave={() => setDragOver(false)}
      onDrop={(e) => { if (e.dataTransfer.files.length) { e.preventDefault(); setDragOver(false); void upload(e.dataTransfer.files); } }}
    >
      <div className="row wrap">
        <button onClick={() => fileInput.current?.click()} disabled={sending}>Upload files…</button>
        <input ref={fileInput} type="file" multiple accept=".docx,.md,.markdown,.txt,.text,.pdf,.vtt,.srt" hidden onChange={(e) => { if (e.target.files) void upload(e.target.files); e.target.value = ''; }} />
        <span className="muted" style={{ fontSize: '0.8rem' }}>Word, PDF (with text), markdown or text — or drop files here. For a whole folder, use Import.</span>
      </div>
      <div className="row wrap">
        <input style={{ flex: 1, minWidth: 220 }} value={label} onChange={(e) => setLabel(e.target.value)} placeholder={kind === 'found' ? 'Where it came from — e.g. “ChatGPT on Clare”' : 'A title for it'} />
        <label className="row muted" style={{ fontSize: '0.8rem' }}>{kind === 'mine' ? 'Written on' : 'Found on'} <input type="date" value={writtenOn} onChange={(e) => setWrittenOn(e.target.value)} /></label>
      </div>
      <ProjectPicker value={projectIds} onChange={setProjectIds} label={kind === 'mine' && about ? 'About the project' : 'For a project'} />
      {kind === 'mine' && projectIds.length > 0 && (
        <label className="row muted project-about-toggle" title="Notes about the project itself — what it is, what it's for. The garden summarises them so it can recognise what belongs, and they still go in your margin like all your writing.">
          <input type="checkbox" checked={about} onChange={(e) => setAbout(e.target.checked)} /> This is about the project itself (a proposal, a plan, what it is)
        </label>
      )}
      <form className="row wrap" onSubmit={(e) => { e.preventDefault(); void addLink(); }}>
        <input style={{ flex: 1, minWidth: 220 }} value={link} onChange={(e) => setLink(e.target.value)} placeholder="Or a Google Doc link — docs.google.com/document/d/…" />
        <button type="submit" className="ghost" disabled={!link.trim() || sending}>Add the Doc</button>
      </form>
      <textarea value={text} onChange={(e) => setText(e.target.value)} rows={12} placeholder={kind === 'found' ? 'Paste a long response here. The chatter gets cut; the substance is kept, attributed, and filed in the right place.' : 'Paste something you wrote. It is kept word for word, and placed in the margin beside what it responds to.'} />
      <div className="spread">
        <span className="muted" style={{ fontSize: '0.78rem' }}>{text.trim() ? `${text.trim().length.toLocaleString('en-GB')} characters${text.trim().length > MAX ? ` — over the ${MAX.toLocaleString('en-GB')} limit; split it` : ''}` : 'Up to 150,000 characters at a time.'}</span>
        <div className="row"><MicButton value={text} onChange={setText} /><button onClick={() => void add()} disabled={!text.trim() || sending || text.trim().length > MAX}>{kind === 'found' ? 'File it in the textbook' : 'Place it in the margin'}</button></div>
      </div>
      {error && <p className="arg-msg-error" style={{ padding: 0, whiteSpace: 'pre-wrap' }}>{error}</p>}
    </div>
  );
}

function AddQuotes({ projectIds, setProjectIds }: ProjectProps) {
  const invalidate = useInvalidateGarden();
  const [text, setText] = useState('');
  const [author, setAuthor] = useState('');
  const [work, setWork] = useState('');
  const [found, setFound] = useState<{ quotes: QuoteCandidate[]; dropped: number } | null>(null);
  const [ticked, setTicked] = useState<Set<number>>(new Set());
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function find() {
    setBusy(true); setError(null); setMsg(null);
    try { const r = await api.parseQuotes(text); setFound(r); setTicked(new Set(r.quotes.map((_, i) => i))); }
    catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }
  async function save() {
    if (!found) return;
    setBusy(true); setError(null);
    try {
      const chosen = found.quotes.filter((_, i) => ticked.has(i)).map((q) => ({ ...q, author: q.author ?? (author.trim() || null), work: q.work ?? (work.trim() || null) }));
      const r = await api.saveQuotes(chosen, projectIds);
      setMsg(`Added ${r.added} quote${r.added === 1 ? '' : 's'}${r.duplicates ? ` (${r.duplicates} already in the bank)` : ''}.`);
      setFound(null); setText(''); invalidate();
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }

  return (
    <div className="card alex-paste-box">
      <div className="row wrap">
        <input style={{ flex: 1, minWidth: 180 }} value={author} onChange={(e) => setAuthor(e.target.value)} placeholder="Author (used when the paste doesn’t say)" />
        <input style={{ flex: 1, minWidth: 180 }} value={work} onChange={(e) => setWork(e.target.value)} placeholder="Work (optional)" />
      </div>
      <ProjectPicker value={projectIds} onChange={setProjectIds} />
      <textarea value={text} onChange={(e) => setText(e.target.value)} rows={9} placeholder="Paste a block of quotations. Claude finds each one; every quote is kept only if it appears word for word in what you pasted." />
      <div className="spread">
        <span className="muted" style={{ fontSize: '0.78rem' }}>You review before anything is saved.</span>
        <div className="row"><MicButton value={text} onChange={setText} /><button onClick={() => void find()} disabled={!text.trim() || busy}>{busy && !found ? 'Reading…' : 'Find the quotes'}</button></div>
      </div>
      {found && (
        <div>
          <p className="muted">{found.quotes.length} quote{found.quotes.length === 1 ? '' : 's'} found{found.dropped ? ` (${found.dropped} that Claude reported couldn’t be found word for word in your paste were left out)` : ''}.</p>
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

const KIND_TITLE: Record<GardenTurn['kind'], string> = { paste: '', reorganise: 'Reconsidered the structure', condense: 'Condensed the textbook', date: 'Dated entries', margin: '', weave: 'Wove themes', feature: 'Chose featured quotes', link: '' };

function TurnCard({ turn }: { turn: GardenTurn }) {
  const qc = useQueryClient();
  const invalidate = useInvalidateGarden();
  const [open, setOpen] = useState(turn.status === 'running' || Date.now() - Date.parse(turn.createdAt) < 3_600_000);
  const [problem, setProblem] = useState<string | null>(null);
  const [undoneHere, setUndoneHere] = useState(false);
  const { data } = useQuery({ queryKey: ['garden', 'turn', turn.id, turn.status], queryFn: () => api.turn(turn.id), enabled: open && turn.status !== 'running' });
  const changes = data?.changes ?? [];
  const undone = undoneHere || (changes.length > 0 && changes.every((c) => c.undoneAt));
  const undoable = turn.kind !== 'weave' && turn.kind !== 'feature' && turn.status !== 'running' && (changes.length > 0 || turn.kind === 'margin' || turn.kind === 'link');
  const title = KIND_TITLE[turn.kind] || (turn.kind === 'margin' ? `Margin: ${turn.sourceLabel ?? 'my writing'}` : turn.kind === 'link' ? `◇ ${turn.sourceLabel ?? 'Project connections'}` : turn.sourceLabel ?? 'Pasted text');
  const when = new Date(turn.createdAt).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

  return (
    <div className="analysis-card">
      <div className="spread">
        <button className="ghost analysis-title" onClick={() => setOpen((o) => !o)}>{open ? '▾' : '▸'} <strong>{title}</strong>{undone && <span className="muted"> · undone</span>}</button>
        <span className="muted" style={{ fontSize: '0.78rem' }}>{when}</span>
      </div>
      {turn.status === 'running' && <p className="muted analysis-progress">⏳ {turn.progress ?? 'Working…'} <span style={{ opacity: 0.7 }}>— you can leave this page; it keeps going.</span></p>}
      {turn.status === 'error' && <p className="arg-msg-error" style={{ padding: 0 }}>{turn.error}</p>}
      {open && turn.status === 'done' && turn.replyMd && <div className="alex-reply"><Markdown text={turn.replyMd} /></div>}
      {open && turn.status !== 'running' && changes.length > 0 && (
        <ul className="arg-changes-list alex-changes">
          {changes.slice(0, 40).map((c) => <li key={c.id} className={`${c.op}${c.undoneAt ? ' undone' : ''}`}>{c.summary}</li>)}
          {changes.length > 40 && <li className="muted">…and {changes.length - 40} more</li>}
        </ul>
      )}
      {open && undoable && !undone && (
        <button className="ghost" onClick={() => { if (window.confirm(turn.kind === 'link' ? 'Undo these project links?\n\nThe links it made are taken away. Nothing in the textbook changes.' : 'Undo this whole job?\n\nEverything it added goes to the Archive and anything it edited goes back as it was (with any project links it made). Your original text stays saved in Sources.')) { setProblem(null); void api.undo(turn.id).then(() => { setUndoneHere(true); invalidate(); void qc.invalidateQueries({ queryKey: ['garden', 'turn'] }); }).catch((e: Error) => setProblem(e.message)); } }}>Undo this</button>
      )}
      {problem && <p className="arg-msg-error" style={{ padding: 0 }}>{problem}</p>}
    </div>
  );
}
