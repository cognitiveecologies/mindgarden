import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '../../lib/api.ts';
import { QuoteCard } from './QuoteCard.tsx';

/**
 * "From your highlights (n)": the passages an entry was distilled from, word for word. Hidden until there are some, and the
 * quotes load only when it is opened — the entry says what they argue; this is the author's own words as proof.
 */
export function Evidence({ entryId }: { entryId: string }) {
  const counts = useQuery({ queryKey: ['evidence-counts'], queryFn: api.evidenceCounts, staleTime: 30_000 });
  const [open, setOpen] = useState(false);
  const n = counts.data?.[entryId] ?? 0;
  const list = useQuery({ queryKey: ['entry-evidence', entryId], queryFn: () => api.entryEvidence(entryId), enabled: open });
  if (!n) return null;
  return (
    <div className="evidence">
      <button className="ghost" onClick={() => setOpen((o) => !o)}>{open ? '▾' : '▸'} From your highlights ({n})</button>
      {open && <div className="evidence-list">{list.data?.map((q) => <QuoteCard key={q.id} q={q} compact />) ?? <p className="muted">Loading…</p>}</div>}
    </div>
  );
}
