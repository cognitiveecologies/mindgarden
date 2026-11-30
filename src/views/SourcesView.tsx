import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '../lib/api.ts';
import { useInvalidateGarden, useProjects, useSourceTags } from '../lib/hooks.ts';
import { PageShell } from '../components/PageShell.tsx';
import type { Source, SourceKind } from '../../shared/types.ts';

const KIND_NAME: Record<SourceKind, string> = { found: 'Found', mine: 'Mine', quotes: 'Quotes' };

/** Everything ever given to the garden, exactly as given — the original behind every entry, margin note and quote. */
export function SourcesView() {
  const [kind, setKind] = useState<SourceKind | ''>('');
  const [q, setQ] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  const list = useQuery({ queryKey: ['sources', kind, q], queryFn: () => api.sources(kind || undefined, q || undefined) });
  const text = useQuery({ queryKey: ['source', open], queryFn: () => api.source(open!), enabled: !!open });
  const { data: tags } = useSourceTags();
  return (
    <PageShell wide>
      <h1 className="hero-title">Sources</h1>
      <p className="hero-sub">Everything you have given the garden, word for word. Nothing here is ever changed or deleted.</p>
      <div className="row wrap" style={{ marginBottom: '1rem' }}>
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search the full text…" style={{ minWidth: 240 }} />
        <div className="seg">{(['', 'found', 'mine', 'quotes'] as const).map((k) => <button key={k} className={kind === k ? 'on' : ''} onClick={() => setKind(k)}>{k ? KIND_NAME[k] : 'All'}</button>)}</div>
      </div>
      {list.data?.length === 0 && <p className="empty-state">Nothing here yet.</p>}
      <ul className="source-list big">
        {list.data?.map((s) => (
          <li key={s.id}>
            <button className="ghost" onClick={() => setOpen(open === s.id ? null : s.id)}>{open === s.id ? '▾' : '▸'} {s.folder ? `${s.folder} / ` : ''}{s.title}</button>
            <span className="muted"> {KIND_NAME[s.kind]} · {s.writtenOn ?? s.createdAt.slice(0, 10)} · {s.length.toLocaleString('en-GB')} characters</span>
            <SourceTags source={s} tags={tags?.[s.id] ?? []} />
            {open === s.id && <pre className="alex-raw">{text.data?.text ?? 'Loading…'}</pre>}
          </li>
        ))}
      </ul>
    </PageShell>
  );
}

/**
 * A source's projects. Tagging one that is already in the garden links everything that came from it — its entries,
 * margin notes, own ideas and quotes — as one job you can undo from the Add page. Untagging stops future links;
 * links already made stay until you dismiss them on the project page.
 */
function SourceTags({ source, tags }: { source: Source; tags: { projectId: string; title: string; role: 'for' | 'about' }[] }) {
  const { data: projects } = useProjects();
  const invalidate = useInvalidateGarden();
  const [msg, setMsg] = useState<string | null>(null);
  if (!projects?.length) return null;
  const untagged = projects.filter((p) => !tags.some((t) => t.projectId === p.id));
  const set = (projectId: string, on: boolean) => void api.tagSource(source.id, projectId, on).then((r) => {
    invalidate();
    setMsg(on ? (r.linked ? `Linked ${r.linked} thing${r.linked === 1 ? '' : 's'} that came from it.` : 'Tagged. What is filed from it from now on will be linked.') : 'Untagged. Links already made stay until you dismiss them on the project page.');
  }).catch((e: Error) => setMsg(e.message));
  return (
    <span className="source-tags">
      {tags.map((t) => <span key={t.projectId} className="chip project-chip on">◇ {t.title}{t.role === 'about' ? ' (about)' : ''} <button className="ghost chip-x" title="Untag" onClick={() => set(t.projectId, false)}>×</button></span>)}
      {untagged.length > 0 && (
        <select className="add-to-project" value="" aria-label="Tag for a project" onChange={(e) => { if (e.target.value) set(e.target.value, true); }}>
          <option value="">+ project…</option>
          {untagged.map((p) => <option key={p.id} value={p.id}>{p.title}</option>)}
        </select>
      )}
      {msg && <span className="muted source-tag-msg"> {msg}</span>}
    </span>
  );
}
