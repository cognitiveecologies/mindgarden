import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { api } from '../../lib/api.ts';
import { useInvalidateGarden } from '../../lib/hooks.ts';
import { WORK_KINDS, type WorkKind } from '../../../shared/quoteReading.ts';

/**
 * Every book and article you have highlighted, with what Claude thinks it is. Change a kind and your word sticks: its
 * highlights are read again (any you set yourself are kept), and if it now feeds the textbook it is distilled.
 */
export function BooksTab() {
  const invalidate = useInvalidateGarden();
  const { data } = useQuery({ queryKey: ['works'], queryFn: api.works });
  const [q, setQ] = useState('');
  const [kind, setKind] = useState('');
  const [msg, setMsg] = useState<string | null>(null);
  const shown = (data ?? []).filter((w) => (!kind || (kind === 'none' ? !w.kind : w.kind === kind)) && (!q.trim() || `${w.title} ${w.author}`.toLowerCase().includes(q.trim().toLowerCase())));
  const unread = (data ?? []).reduce((n, w) => n + w.counts.unread, 0);

  async function setK(id: string, k: WorkKind) {
    try {
      const r = await api.setWorkKind(id, k);
      setMsg(r.queued ? 'Saved. Another job is running, so that book’s highlights will be re-read the next time highlights are read.' : 'Saved — re-reading that book in the background (see Add).');
      invalidate();
    } catch (e) { setMsg((e as Error).message); }
  }

  return (
    <>
      <div className="row wrap filter-row">
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Find a book or author…" style={{ minWidth: 220 }} />
        <select value={kind} onChange={(e) => setKind(e.target.value)}><option value="">All kinds</option>{WORK_KINDS.map((k) => <option key={k} value={k}>{k}</option>)}<option value="none">not classified yet</option></select>
        <span className="muted">{shown.length} of {data?.length ?? 0} works</span>
        {unread > 0 && <button className="ghost" onClick={() => void api.readHighlights().then(() => { setMsg('Reading started — follow it under Add.'); invalidate(); }).catch((e: Error) => setMsg(e.message))}>Read my highlights ({unread.toLocaleString('en-GB')})</button>}
      </div>
      {msg && <p className="muted">{msg}</p>}
      <table className="import-table books-table">
        <thead><tr><th>Book</th><th>Kind</th><th>Highlights</th><th>In the textbook</th></tr></thead>
        <tbody>
          {shown.map((w) => (
            <tr key={w.id}>
              <td><strong>{w.title}</strong><div className="muted">{w.author || 'unknown author'}{w.year ? ` · ${w.year}` : ''}{w.genre ? ` · ${w.genre}` : ''}</div></td>
              <td>
                <select value={w.kind ?? ''} onChange={(e) => void setK(w.id, e.target.value as WorkKind)} title={w.reason ?? ''}>
                  <option value="" disabled>?</option>{WORK_KINDS.map((k) => <option key={k} value={k}>{k}</option>)}
                </select>
                {w.kindSource === 'writer' && <span className="muted"> ·you</span>}
              </td>
              <td><Link to={`/quotes?work=${encodeURIComponent(w.title)}`}>{w.counts.total}</Link> <span className="muted">· {w.counts.craft} writing · {w.counts.idea} ideas{w.counts.unread ? ` · ${w.counts.unread} unread` : ''}{w.counts.withNotes ? ` · ${w.counts.withNotes} with your note` : ''}</span></td>
              <td>{w.entries.length ? w.entries.map((e) => <span key={e.id} className="chip">{e.title}</span>) : <span className="muted">{w.kind === 'nonfiction' || w.kind === 'hybrid' ? (w.counts.idea ? 'not yet' : '—') : '—'}</span>}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}
