import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { api } from '../../lib/api.ts';
import { useInvalidateGarden } from '../../lib/hooks.ts';
import { QuoteCard } from './QuoteCard.tsx';
import { TECHNIQUES, WORK_KINDS, type WorkKind } from '../../../shared/quoteReading.ts';

const PAGE = 40;
const COLORS = ['orange', 'blue', 'pink', 'aqua', 'yellow'];

/** Every highlight, with filters for the two things that matter: what the book is, and why the passage was kept. */
export function AllTab() {
  const [params, setParams] = useSearchParams();
  const get = (k: string) => params.get(k) ?? '';
  const [q, setQ] = useState(get('q'));
  const [page, setPage] = useState(0);
  const invalidate = useInvalidateGarden();
  const set = (k: string, v: string) => { const n = new URLSearchParams(params); if (v) n.set(k, v); else n.delete(k); if (k === 'author') n.delete('work'); setParams(n, { replace: true }); setPage(0); };
  const works = useQuery({ queryKey: ['works'], queryFn: api.works });
  const strands = useQuery({ queryKey: ['strands'], queryFn: api.strands });
  const filters = { q, author: get('author'), work: get('work'), kind: (get('kind') || undefined) as WorkKind | undefined, role: (get('role') || undefined) as 'craft' | 'idea' | undefined, technique: get('technique'), strand: get('strand'), color: get('color'), hasNote: get('hasNote') === '1' };
  const list = useQuery({ queryKey: ['quotes', filters, page], queryFn: () => api.quotes({ ...filters, offset: page * PAGE, limit: PAGE }) });
  const authors = [...new Set((works.data ?? []).map((w) => w.author).filter(Boolean))].sort();
  const worksOf = (works.data ?? []).filter((w) => !get('author') || w.author === get('author'));
  const total = list.data?.total ?? 0;
  const unread = (works.data ?? []).reduce((n, w) => n + w.counts.unread, 0);

  return (
    <>
      <div className="row wrap filter-row">
        <input value={q} onChange={(e) => { setQ(e.target.value); setPage(0); }} placeholder="Search quotes, notes, glosses…" style={{ minWidth: 220 }} />
        <select value={get('kind')} onChange={(e) => set('kind', e.target.value)}><option value="">Any kind of book</option>{WORK_KINDS.map((k) => <option key={k} value={k}>{k}</option>)}</select>
        <select value={get('role')} onChange={(e) => set('role', e.target.value)}><option value="">Kept for…</option><option value="craft">the writing</option><option value="idea">the idea</option></select>
        <select value={get('technique')} onChange={(e) => set('technique', e.target.value)}><option value="">Any technique</option>{TECHNIQUES.map((t) => <option key={t} value={t}>{t}</option>)}</select>
        <select value={get('author')} onChange={(e) => set('author', e.target.value)}><option value="">All authors</option>{authors.map((a) => <option key={a} value={a}>{a}</option>)}</select>
        <select value={get('work')} onChange={(e) => set('work', e.target.value)}><option value="">All works</option>{worksOf.map((w) => <option key={w.id} value={w.title}>{w.title} ({w.counts.total})</option>)}</select>
        <select value={get('strand')} onChange={(e) => set('strand', e.target.value)}><option value="">Any strand</option>{(strands.data ?? []).map((s) => <option key={s.id} value={s.id}>{s.title}</option>)}</select>
        <select value={get('color')} onChange={(e) => set('color', e.target.value)}><option value="">Any colour</option>{COLORS.map((c) => <option key={c} value={c}>{c}</option>)}</select>
        <label className="row muted" style={{ gap: '0.3rem' }}><input type="checkbox" checked={get('hasNote') === '1'} onChange={(e) => set('hasNote', e.target.checked ? '1' : '')} /> with my note</label>
      </div>
      {unread > 0 && (
        <p className="muted unread-note">
          {unread.toLocaleString('en-GB')} highlight{unread === 1 ? ' hasn’t' : 's haven’t'} been read yet (so they show no reason or tags).{' '}
          <button className="ghost" onClick={() => void api.readHighlights().then(() => { invalidate(); }).catch((e: Error) => window.alert(e.message))}>Read them now</button> <span>— runs in the background; follow it under Add.</span>
        </p>
      )}
      {list.isLoading && <p className="muted">Loading…</p>}
      {total === 0 && !list.isLoading && <p className="empty-state">No quotes match. Add some under Add, or import a Readwise folder.</p>}
      {list.data?.quotes.map((qt) => <QuoteCard key={qt.id} q={qt} />)}
      {total > PAGE && (
        <div className="row" style={{ marginTop: '1rem' }}>
          <button className="ghost" disabled={page === 0} onClick={() => setPage((p) => p - 1)}>← Back</button>
          <span className="muted">{page * PAGE + 1}–{Math.min(total, (page + 1) * PAGE)} of {total.toLocaleString('en-GB')}</span>
          <button className="ghost" disabled={(page + 1) * PAGE >= total} onClick={() => setPage((p) => p + 1)}>More →</button>
        </div>
      )}
    </>
  );
}
