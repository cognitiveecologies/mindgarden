import { useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { api } from '../lib/api.ts';
import { useChronological, useFeatured, useGarden, useInvalidateGarden, useMargins, useProjects, useThemes } from '../lib/hooks.ts';
import { projectSubtree } from '../../shared/projectView.ts';
import { PageShell } from '../components/PageShell.tsx';
import { Outline, sectionOutline, type OutlineItem } from '../components/Outline.tsx';
import { DomainsView, EntryRow, type TextbookData } from '../components/Textbook.tsx';
import { OwnIdeaCard } from '../components/Margin.tsx';
import type { GardenEntry, GardenSearchHit, MarginNote, OwnEntry } from '../../shared/types.ts';

type View = 'domains' | 'themes' | 'chronological';
const VIEWS: { id: View; label: string; hint: string }[] = [
  { id: 'domains', label: 'Domains', hint: 'Sorted by the field each idea belongs to' },
  { id: 'themes', label: 'Themes', hint: 'Threads that run across domains' },
  { id: 'chronological', label: 'Chronological', hint: 'In the order the ideas happened' },
];

export function GardenView() {
  const [params, setParams] = useSearchParams();
  const view = (VIEWS.find((v) => v.id === params.get('view'))?.id ?? 'domains') as View;
  const [annotated, setAnnotated] = useState(() => { try { return localStorage.getItem('mindgarden.annotated') === '1'; } catch { return false; } });
  const [layerId, setLayerId] = useState<string | null>(() => { try { return localStorage.getItem('mindgarden.layer') || null; } catch { return null; } });
  const [highlight, setHighlight] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [q, setQ] = useState('');
  const [hits, setHits] = useState<GardenSearchHit[] | null>(null);
  const invalidate = useInvalidateGarden();

  const { data: garden } = useGarden();
  const { data: margins } = useMargins();
  const { data: featured } = useFeatured();
  const chrono = useChronological(view === 'chronological');
  const themes = useThemes(view === 'themes');
  const { data: projectList } = useProjects();

  const setView = (v: View) => setParams(v === 'domains' ? {} : { view: v }, { replace: true });
  const toggleAnnotated = (on: boolean) => { setAnnotated(on); try { localStorage.setItem('mindgarden.annotated', on ? '1' : '0'); } catch { /* ignore */ } };
  const chooseLayer = (id: string | null) => { setLayerId(id); try { localStorage.setItem('mindgarden.layer', id ?? ''); } catch { /* ignore */ } };
  const titles = useMemo(() => new Map((projectList ?? []).map((p) => [p.id, p.title])), [projectList]);
  const layer = layerId && titles.has(layerId) ? layerId : null;

  const data: TextbookData | null = useMemo(() => {
    if (!garden) return null;
    const notesByEntry = new Map<string, MarginNote[]>();
    for (const n of margins?.notes ?? []) if (n.entryId) notesByEntry.set(n.entryId, [...(notesByEntry.get(n.entryId) ?? []), n]);
    const ownBySection = new Map<string | null, OwnEntry[]>();
    for (const o of margins?.own ?? []) ownBySection.set(o.sectionId, [...(ownBySection.get(o.sectionId) ?? []), o]);
    return {
      zoteroLoaded: garden.zoteroLoaded, sections: garden.sections, entries: garden.entries, notesByEntry, ownBySection, featured: featured ?? {}, annotated, highlightEntryId: highlight,
      layer: titles.size ? { titles, byEntry: garden.projectsByEntry, highlight: layer } : undefined,
    };
  }, [garden, margins, featured, annotated, highlight, titles, layer]);

  // Arriving from a project page ("↗ in the garden"): jump to that entry in the whole textbook.
  const entryParam = params.get('entry');
  useEffect(() => {
    if (!entryParam || !garden) return;
    setParams({}, { replace: true });
    jumpTo(entryParam);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entryParam, !!garden]);

  if (!garden || !data) return <PageShell full><p className="muted">Loading…</p></PageShell>;

  const running = garden.turns.filter((t) => t.status === 'running');
  const pct = Math.min(100, Math.round((garden.words / garden.budget) * 100));
  const unplaced = (margins?.notes ?? []).filter((n) => !n.entryId && !n.ownEntryId);
  const entryById = new Map(garden.entries.map((e) => [e.id, e]));

  const layerSections = layer ? new Set(projectSubtree(garden.sections, garden.entries.filter((e) => garden.projectsByEntry[e.id]?.includes(layer))).map((s) => s.id)) : undefined;
  const outline: OutlineItem[] = view === 'domains' ? sectionOutline(garden.sections, 1, layerSections)
    : view === 'themes' ? (themes.data?.structure.threads ?? []).map((t) => ({ id: `thread-${t.id}`, title: t.title, depth: 0 as const }))
    : (chrono.data ?? []).map((p) => ({ id: `period-${p.key}`, title: p.title, depth: 0 as const }));

  async function runSearch() {
    if (!q.trim()) { setHits(null); return; }
    try { setHits(await api.search(q.trim())); setError(null); } catch (e) { setError((e as Error).message); }
  }
  function jumpTo(id: string) {
    setHits(null);
    if (view !== 'domains') setView('domains');
    setHighlight(id);
    setTimeout(() => document.getElementById(`entry-${id}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' }), 150);
  }

  const empty = garden.sections.length === 0 && garden.entries.length === 0;

  return (
    <PageShell full>
      <div className="garden-bar">
        <div className="seg" role="tablist">{VIEWS.map((v) => <button key={v.id} role="tab" aria-selected={view === v.id} className={view === v.id ? 'on' : ''} title={v.hint} onClick={() => setView(v.id)}>{v.label}</button>)}</div>
        <label className="row" style={{ gap: '0.4rem', cursor: 'pointer' }} title="Show your own thinking in a column on the right, beside what it responds to">
          <input type="checkbox" checked={annotated} onChange={(e) => toggleAnnotated(e.target.checked)} /> Annotated with my thoughts
        </label>
        {titles.size > 0 && (
          <label className="row layer-pick" title="Show one project as a layer over the whole textbook — its entries get a coloured rule, nothing moves">
            <span className="muted">Project layer</span>
            <select value={layer ?? ''} onChange={(e) => chooseLayer(e.target.value || null)}>
              <option value="">none</option>
              {[...titles].map(([id, title]) => <option key={id} value={id}>{title}</option>)}
            </select>
          </label>
        )}
        <form className="search-box" onSubmit={(e) => { e.preventDefault(); void runSearch(); }}>
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search by meaning…" />
          {hits && <button type="button" className="ghost" onClick={() => { setHits(null); setQ(''); }}>Clear</button>}
        </form>
        <div className="meter" title={`${garden.words.toLocaleString('en-GB')} words of a ${garden.budget.toLocaleString('en-GB')}-word budget`}>
          <div className={`meter-bar${pct >= 100 ? ' over' : pct >= 85 ? ' near' : ''}`}><i style={{ width: `${pct}%` }} /></div>
          <span>{garden.words.toLocaleString('en-GB')} / {garden.budget.toLocaleString('en-GB')} words</span>
          {pct >= 85 && <button className="ghost" onClick={() => { if (window.confirm('Ask the librarian to condense the textbook?\n\nIt merges overlap and tightens wordy entries. Your original sources are untouched and the whole pass can be undone.')) void api.condense().then(invalidate).catch((e: Error) => setError(e.message)); }}>Condense…</button>}
        </div>
      </div>

      {error && <p className="arg-msg-error" style={{ padding: 0 }}>{error}</p>}
      {running.map((t) => <div key={t.id} className="running-banner">⏳ {t.sourceLabel ?? t.kind}: {t.progress ?? 'working…'}</div>)}
      {hits && (
        <div className="search-results">
          {hits.length === 0 ? <p className="muted" style={{ margin: 0 }}>Nothing close to that.</p> : hits.map((h) => <button key={h.entry.id} className="ghost" onClick={() => jumpTo(h.entry.id)}><strong>{h.entry.title}</strong> <span className="muted">— {h.sectionPath}</span></button>)}
        </div>
      )}

      {empty ? (
        <div className="empty-state">
          <p>The garden is empty.</p>
          <p style={{ fontStyle: 'normal', fontSize: '0.9rem' }}><Link to="/add">Paste or upload something</Link>, or <Link to="/import">import a whole folder of notes</Link> (an Obsidian vault, say) — the librarian condenses it into a textbook, sorted by domain.</p>
        </div>
      ) : (
        <div className="garden-layout">
          <Outline items={outline} />
          <div className={`garden-main${annotated ? '' : ' plain'}`}>
            {view === 'domains' && <DomainsView data={data} />}
            {view === 'themes' && <ThemesBody data={data} entryById={entryById} themes={themes.data ?? null} loading={themes.isLoading} onError={setError} />}
            {view === 'chronological' && <ChronoBody data={data} entryById={entryById} periods={chrono.data ?? []} onError={setError} />}
            {annotated && unplaced.length > 0 && (
              <section className="margin-cell unplaced">
                <h3 className="muted">Thoughts without a home yet</h3>
                <div className="own-idea"><div className="own-idea-tag">mine</div>{unplaced.slice(0, 60).map((n) => <UnplacedNote key={n.id} note={n} entries={garden.entries} />)}</div>
              </section>
            )}
          </div>
        </div>
      )}
    </PageShell>
  );
}

function UnplacedNote({ note, entries }: { note: MarginNote; entries: GardenEntry[] }) {
  const invalidate = useInvalidateGarden();
  return (
    <div className="margin-note">
      <div className="margin-gist">{note.gist}</div>
      <div className="margin-text clamp"><span>{note.text}</span></div>
      <div className="margin-meta muted">{new Date(note.date).toLocaleDateString('en-GB')} · {note.sourceTitle}</div>
      <label className="row" style={{ fontSize: '0.78rem', marginTop: '0.3rem' }}>Put beside
        <select value="" onChange={(e) => { if (e.target.value) void api.moveMargin(note.id, e.target.value).then(invalidate); }}>
          <option value="">an entry…</option>
          {entries.map((e) => <option key={e.id} value={e.id}>{e.title}</option>)}
        </select>
      </label>
    </div>
  );
}

function ThemesBody({ data, entryById, themes, loading, onError }: { data: TextbookData; entryById: Map<string, GardenEntry>; themes: Awaited<ReturnType<typeof api.themes>> | null; loading: boolean; onError: (m: string | null) => void }) {
  const invalidate = useInvalidateGarden();
  const [busy, setBusy] = useState(false);
  const weave = async () => { setBusy(true); try { await api.weave(); invalidate(); } catch (e) { onError((e as Error).message); } finally { setBusy(false); } };
  const ownById = new Map([...data.ownBySection.values()].flat().map((o) => [o.id, o]));
  if (loading) return <p className="muted">Loading…</p>;
  return (
    <div className="view-body">
      <div className="row wrap" style={{ marginBottom: '1rem' }}>
        <button onClick={() => void weave()} disabled={busy}>{themes ? 'Re-weave themes' : 'Weave themes'}</button>
        <ThemeHistory />
        <span className="muted" style={{ fontSize: '0.85rem' }}>{themes ? `Woven ${new Date(themes.createdAt).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}. The same entries, regrouped by the threads that run through them — the previous weave is kept.` : 'Claude reads every entry and finds the threads that run across your domains. Takes a minute or two.'}</span>
      </div>
      {themes?.structure.threads.map((t) => (
        <section key={t.id} className="thread" id={`thread-${t.id}`}>
          <h2>{t.title}</h2>
          <p className="thread-intro">{t.intro}</p>
          {t.entryIds.map((id) => entryById.get(id)).filter((e): e is GardenEntry => !!e).map((e) => <EntryRow key={e.id} entry={e} data={data} anchor={`thread-${t.id}-${e.id}`} onError={onError} showPath />)}
          {data.annotated && t.ownEntryIds.map((id) => ownById.get(id)).filter((o): o is OwnEntry => !!o).map((o) => <div key={o.id} className="row-grid"><div /><OwnIdeaCard idea={o} /></div>)}
        </section>
      ))}
    </div>
  );
}

function ChronoBody({ data, entryById, periods, onError }: { data: TextbookData; entryById: Map<string, GardenEntry>; periods: { key: string; title: string; entryIds: string[] }[]; onError: (m: string | null) => void }) {
  const invalidate = useInvalidateGarden();
  const [busy, setBusy] = useState(false);
  const undated = periods.find((p) => p.key === 'undated')?.entryIds.length ?? 0;
  const date = async () => { setBusy(true); try { await api.dateUndated(); invalidate(); } catch (e) { onError((e as Error).message); } finally { setBusy(false); } };
  return (
    <div className="view-body">
      <div className="row wrap" style={{ marginBottom: '0.6rem' }}>
        <span className="muted" style={{ fontSize: '0.85rem' }}>In the order the <em>ideas</em> happened (not when you read them).</span>
        {undated > 0 && <button className="ghost" disabled={busy} onClick={() => void date()}>Date the {undated} undated entr{undated === 1 ? 'y' : 'ies'}</button>}
      </div>
      {periods.map((p) => (
        <section key={p.key} className="period" id={`period-${p.key}`}>
          <h2>{p.title}</h2>
          {p.entryIds.map((id) => entryById.get(id)).filter((e): e is GardenEntry => !!e).map((e) => <EntryRow key={e.id} entry={e} data={data} anchor={`period-${p.key}-${e.id}`} onError={onError} showPath />)}
        </section>
      ))}
    </div>
  );
}

/** Earlier weaves — pick one to show it again. A re-weave never replaces the last one, so any of them can come back. */
function ThemeHistory() {
  const invalidate = useInvalidateGarden();
  const { data } = useQuery({ queryKey: ['views', 'themes', 'versions'], queryFn: api.themeVersions });
  if (!data || data.length < 2) return null;
  return (
    <label className="row muted" style={{ fontSize: '0.82rem' }}>History
      <select value={data.find((v) => v.current)?.id ?? ''} onChange={(e) => void api.restoreThemes(e.target.value).then(invalidate)}>
        {data.map((v) => <option key={v.id} value={v.id}>{new Date(v.createdAt).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })} — {v.threads} themes{v.current ? ' (showing)' : ''}</option>)}
      </select>
    </label>
  );
}
