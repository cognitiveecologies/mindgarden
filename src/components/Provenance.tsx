import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '../lib/api.ts';

/** Where an entry came from: the turn(s) that filed it, and the raw sources behind them — always readable word for word. */
export function Provenance({ turnIds }: { turnIds: string[] }) {
  const [open, setOpen] = useState<string | null>(null);
  if (turnIds.length === 0) return null;
  return (
    <div className="alex-provenance muted">
      From:{' '}
      {turnIds.slice(0, 4).map((id) => <TurnChip key={id} turnId={id} open={open === id} onToggle={() => setOpen(open === id ? null : id)} />)}
      {turnIds.length > 4 && <span> +{turnIds.length - 4} more</span>}
      {open && <SourcesPanel turnId={open} onClose={() => setOpen(null)} />}
    </div>
  );
}

function TurnChip({ turnId, open, onToggle }: { turnId: string; open: boolean; onToggle: () => void }) {
  const { data } = useQuery({ queryKey: ['turn-label', turnId], queryFn: () => api.turn(turnId), staleTime: Infinity });
  const t = data?.turn;
  const label = t ? (t.sourceLabel ?? (t.kind === 'reorganise' ? 'reorganising' : t.kind === 'condense' ? 'condensing' : 'pasted text')) : '…';
  return (
    <button className={`ghost alex-paste-chip${open ? ' open' : ''}`} onClick={onToggle} title="See the source this was distilled from">
      {label}{t ? ` · ${new Date(t.createdAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}` : ''}
    </button>
  );
}

function SourcesPanel({ turnId, onClose }: { turnId: string; onClose: () => void }) {
  const { data } = useQuery({ queryKey: ['turn-sources', turnId], queryFn: () => api.turnSources(turnId) });
  const [reading, setReading] = useState<string | null>(null);
  const text = useQuery({ queryKey: ['source', reading], queryFn: () => api.source(reading!), enabled: !!reading });
  return (
    <div className="alex-paste-view card">
      <div className="spread"><strong>The source{data && data.length > 1 ? 's' : ''}, as given</strong><button className="ghost" onClick={onClose}>Close</button></div>
      {!data && <p className="muted">Loading…</p>}
      {data?.length === 0 && <p className="muted">No stored source for this one (it was a reorganising or condensing pass).</p>}
      <ul className="source-list">
        {data?.map((s) => (
          <li key={s.id}>
            <button className="ghost" onClick={() => setReading(reading === s.id ? null : s.id)}>{reading === s.id ? '▾' : '▸'} {s.folder ? `${s.folder} / ` : ''}{s.title}</button>
            <span className="muted"> {s.writtenOn ?? s.createdAt.slice(0, 10)} · {s.length.toLocaleString('en-GB')} characters</span>
            {reading === s.id && <pre className="alex-raw">{text.data?.text ?? 'Loading…'}</pre>}
          </li>
        ))}
      </ul>
    </div>
  );
}
