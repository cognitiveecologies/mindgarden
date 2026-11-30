import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { api } from '../../lib/api.ts';
import { QuoteCard } from './QuoteCard.tsx';

/** Threads that run across everything you highlighted — fiction and nonfiction together. The grouping is by meaning (done by code); Claude only named them. */
export function StrandsTab() {
  const { data } = useQuery({ queryKey: ['strands'], queryFn: api.strands });
  if (!data) return <p className="muted">Loading…</p>;
  if (data.length === 0) return <p className="empty-state">No strands yet. They are built once your highlights have been read and embedded (at the end of an import, or from Books → Read my highlights).</p>;
  return (
    <>
      <p className="hero-sub" style={{ margin: '0 0 1rem' }}>Threads that run through everything you highlighted. Each mixes writing you loved with ideas you kept.</p>
      {data.map((s) => (
        <section key={s.id} className="strand">
          <h2>{s.title} <span className="muted count">{s.size}</span></h2>
          <p className="thread-intro">{s.description}</p>
          <div className="mix" title={`${s.craft} kept for the writing, ${s.idea} kept for the idea`}>
            <i className="craft" style={{ flex: s.craft || 0.0001 }} /><i className="idea" style={{ flex: s.idea || 0.0001 }} />
            <span className="muted">{s.craft} writing · {s.idea} ideas</span>
          </div>
          {s.quotes.slice(0, 6).map((q) => <QuoteCard key={q.id} q={q} compact />)}
          {s.size > 6 && <p className="muted"><Link to={`/quotes?strand=${s.id}`}>See all {s.size} →</Link></p>}
        </section>
      ))}
    </>
  );
}
