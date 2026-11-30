import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { api } from '../../lib/api.ts';
import { Markdown } from '../Markdown.tsx';
import { QuoteCard } from './QuoteCard.tsx';

/**
 * The commonplace book: passages you kept for how they are written, grouped by what each does well. Pick an author to see
 * Claude's note on what you seem to love in their writing, then their passages. Everything here is the author's words; the
 * glosses and the author notes are Claude's and say so.
 */
export function WritingTab() {
  const [author, setAuthor] = useState('');
  const { data } = useQuery({ queryKey: ['commonplace', author], queryFn: () => api.commonplace(author || undefined) });
  const works = useQuery({ queryKey: ['works'], queryFn: api.works });
  const authors = [...new Set((works.data ?? []).filter((w) => w.counts.craft > 0 && w.author).map((w) => w.author))].sort();
  const note = author ? data?.notes.find((n) => n.author === author) : null;
  const all = data?.groups.reduce((n, g) => n + g.total, 0) ?? 0;

  return (
    <>
      <p className="hero-sub" style={{ margin: '0 0 0.8rem' }}>Writing you loved — grouped by what each passage does. {all ? `${all.toLocaleString('en-GB')} passages.` : ''}</p>
      <div className="row wrap filter-row">
        <select value={author} onChange={(e) => setAuthor(e.target.value)}><option value="">All authors</option>{authors.map((a) => <option key={a} value={a}>{a}</option>)}</select>
      </div>
      {note && (
        <div className="author-note">
          <div className="by-claude-head"><span className="by-claude">Claude</span> What you seem to love in {note.author}’s writing <span className="muted">· from {note.quoteCount} passages</span></div>
          <Markdown text={note.noteMd} />
        </div>
      )}
      {!author && (data?.notes.length ?? 0) > 0 && (
        <p className="muted">Pick an author to read Claude’s note on what you seem to love in their writing ({data!.notes.length} written).</p>
      )}
      {data && data.groups.length === 0 && <p className="empty-state">Nothing here yet — passages show up once your highlights have been read and some are marked as kept for the writing.</p>}
      {data?.groups.map((g) => (
        <section key={g.technique} className="technique-group">
          <h2>{g.technique} <span className="muted count">{g.total}</span></h2>
          {g.quotes.map((q) => <QuoteCard key={q.id} q={q} />)}
          {g.total > g.quotes.length && <p className="muted"><Link to={`/quotes?role=craft&technique=${encodeURIComponent(g.technique)}${author ? `&author=${encodeURIComponent(author)}` : ''}`}>See all {g.total} →</Link></p>}
        </section>
      ))}
    </>
  );
}
