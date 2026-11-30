import { useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { api } from '../lib/api.ts';
import { useChronological, useGarden, useInvalidateGarden, useMargins, useProjectBook, useProjects, useThemes } from '../lib/hooks.ts';
import { PageShell } from '../components/PageShell.tsx';
import { Outline, sectionOutline, type OutlineItem } from '../components/Outline.tsx';
import { DomainsView, EntryRow, FeaturedQuotes, type TextbookData } from '../components/Textbook.tsx';
import { NoteCard } from '../components/Margin.tsx';
import { Markdown } from '../components/Markdown.tsx';
import { MicButton } from '../components/MicButton.tsx';
import { STATUS_LABEL } from './ProjectsView.tsx';
import { projectSubtree } from '../../shared/projectView.ts';
import type { GardenEntry, MarginNote, OwnEntry, ProjectBook, ProjectLink, ProjectStatus } from '../../shared/types.ts';

type Tab = 'domains' | 'chronological' | 'themes' | 'sources';
const TABS: { id: Tab; label: string; hint: string }[] = [
  { id: 'domains', label: 'Domains', hint: 'In the textbook’s own order' },
  { id: 'chronological', label: 'Chronological', hint: 'In the order the ideas happened' },
  { id: 'themes', label: 'Themes', hint: 'The garden’s threads that run through this project' },
  { id: 'sources', label: 'Sources', hint: 'What you tagged for (or about) this project' },
];

const ORIGIN: Record<ProjectLink['origin'], string> = { writer: 'Linked by you', source: 'Inherited from tagged material', garden: 'Linked by the garden' };

/**
 * A project's mini textbook. The entries are the textbook's own — the same rows, in the same domain order, filtered to
 * the ones linked to this project — so it is a way of reading the whole, never a copy of part of it. Every entry links
 * back to its place in the garden.
 */
export function ProjectView() {
  const { id } = useParams();
  const navigate = useNavigate();
  const invalidate = useInvalidateGarden();
  const { data: book, error: bookError } = useProjectBook(id);
  const { data: garden } = useGarden();
  const { data: margins } = useMargins();
  const { data: projectList } = useProjects();
  const [tab, setTab] = useState<Tab>('domains');
  const [annotated, setAnnotated] = useState(() => { try { return localStorage.getItem('mindgarden.annotated') === '1'; } catch { return false; } });
  const [error, setError] = useState<string | null>(null);
  const chrono = useChronological(tab === 'chronological');
  const themes = useThemes(tab === 'themes');

  const linkByEntry = useMemo(() => new Map((book?.links ?? []).filter((l) => l.target === 'entry').map((l) => [l.targetId, l])), [book]);

  const data: TextbookData | null = useMemo(() => {
    if (!garden || !book) return null;
    const inBook = new Set(book.entryIds);
    const entries = garden.entries.filter((e) => inBook.has(e.id));
    const sections = projectSubtree(garden.sections, entries);
    const shown = new Set(sections.map((s) => s.id));
    const notesByEntry = new Map<string, MarginNote[]>();
    for (const n of margins?.notes ?? []) if (n.entryId && inBook.has(n.entryId)) notesByEntry.set(n.entryId, [...(notesByEntry.get(n.entryId) ?? []), n]);
    const ownBySection = new Map<string | null, OwnEntry[]>();
    for (const o of book.own) { const k = o.sectionId && shown.has(o.sectionId) ? o.sectionId : null; ownBySection.set(k, [...(ownBySection.get(k) ?? []), o]); }
    const titles = new Map((projectList ?? []).map((p) => [p.id, p.title]));
    return {
      zoteroLoaded: garden.zoteroLoaded, sections, entries, notesByEntry, ownBySection, featured: {}, annotated, highlightEntryId: null,
      layer: { titles, byEntry: garden.projectsByEntry, highlight: null, mini: true, entryExtra: (e: GardenEntry) => <LinkBar entry={e} link={linkByEntry.get(e.id)} onError={setError} /> },
    };
  }, [garden, book, margins, annotated, projectList, linkByEntry]);

  if (bookError) return <PageShell><p className="empty-state">That project could not be found. <Link to="/projects">All projects</Link></p></PageShell>;
  if (!book || !garden || !data) return <PageShell full><p className="muted">Loading…</p></PageShell>;

  const p = book.project;
  const running = garden.turns.filter((t) => t.status === 'running');
  const suggested = book.links.filter((l) => l.status === 'suggested');
  const words = data.entries.reduce((n, e) => n + (e.bodyMd.trim() ? e.bodyMd.trim().split(/\s+/).length : 0), 0);
  const entryById = new Map(data.entries.map((e) => [e.id, e]));
  const toggleAnnotated = (on: boolean) => { setAnnotated(on); try { localStorage.setItem('mindgarden.annotated', on ? '1' : '0'); } catch { /* ignore */ } };
  const act = (fn: () => Promise<unknown>) => { setError(null); void fn().then(invalidate).catch((e: Error) => setError(e.message)); };
  const keepAll = () => act(async () => { for (const l of suggested) await api.keepLink(l.id); });
  // Their notes linked to the project that do not sit beside one of its entries.
  const looseNotes = book.notes.filter((n) => !(n.entryId && entryById.has(n.entryId)) && !n.ownEntryId);

  const outline: OutlineItem[] = tab === 'domains' ? sectionOutline(data.sections)
    : tab === 'chronological' ? periodsFor(chrono.data ?? [], entryById).map((x) => ({ id: `period-${x.key}`, title: x.title, depth: 0 as const }))
    : tab === 'themes' ? threadsFor(themes.data?.structure.threads ?? [], entryById).map((t) => ({ id: `thread-${t.id}`, title: t.title, depth: 0 as const }))
    : [];

  return (
    <PageShell full>
      <div className="project-head">
        <div className="muted project-crumb"><Link to="/projects">Projects</Link> ›</div>
        <ProjectHeader book={book} onError={setError} />
        <div className="garden-bar">
          <div className="seg" role="tablist">{TABS.map((t) => <button key={t.id} role="tab" aria-selected={tab === t.id} className={tab === t.id ? 'on' : ''} title={t.hint} onClick={() => setTab(t.id)}>{t.label}</button>)}</div>
          <label className="row" style={{ gap: '0.4rem', cursor: 'pointer' }} title="Show your own thinking in a column on the right"><input type="checkbox" checked={annotated} onChange={(e) => toggleAnnotated(e.target.checked)} /> Annotated with my thoughts</label>
          <button className="ghost" onClick={() => navigate(`/add?project=${p.id}`)}>Add material for this project</button>
          <button className="ghost" title="The garden ranks everything already in it against this project and suggests what belongs. Each pass sees what you have kept since." onClick={() => act(() => api.backRead(p.id))}>Read the garden for this project</button>
          <a className="ghost button-link" href={`/api/projects/${p.id}/export.md`}>Export</a>
          <span className="meter muted">{data.entries.length} entr{data.entries.length === 1 ? 'y' : 'ies'} · {words.toLocaleString('en-GB')} words</span>
        </div>
      </div>

      {error && <p className="arg-msg-error" style={{ padding: 0 }}>{error}</p>}
      {running.map((t) => <div key={t.id} className="running-banner">⏳ {t.sourceLabel ?? t.kind}: {t.progress ?? 'working…'}</div>)}
      {suggested.length > 0 && (
        <div className="suggest-banner">
          <span>◇ The garden has linked <strong>{suggested.length}</strong> thing{suggested.length === 1 ? '' : 's'} to this project on its own. They are marked below — keep them, or say “not this project” and it won’t suggest them again.</span>
          <button className="ghost" onClick={keepAll}>Keep all {suggested.length}</button>
        </div>
      )}

      {data.entries.length === 0 && book.own.length === 0 && book.quotes.length === 0 && tab !== 'sources' ? (
        <div className="empty-state">
          <p>Nothing is linked to this project yet.</p>
          <p style={{ fontStyle: 'normal', fontSize: '0.9rem' }}><Link to={`/add?project=${p.id}`}>Add material for it</Link>, tag things already in the garden on the <Link to="/sources">Sources</Link> page, or ask the garden to <button className="linklike" onClick={() => act(() => api.backRead(p.id))}>read itself for this project</button>.</p>
        </div>
      ) : (
        <div className="garden-layout">
          <Outline items={outline} />
          <div className={`garden-main${annotated ? '' : ' plain'}`}>
            {tab === 'domains' && <DomainsView data={data} />}
            {tab === 'chronological' && (
              <div className="view-body">
                {periodsFor(chrono.data ?? [], entryById).map((x) => (
                  <section key={x.key} className="period" id={`period-${x.key}`}><h2>{x.title}</h2>
                    {x.entryIds.map((eid) => <EntryRow key={eid} entry={entryById.get(eid)!} data={data} anchor={`period-${x.key}-${eid}`} onError={setError} showPath />)}
                  </section>
                ))}
              </div>
            )}
            {tab === 'themes' && (
              <div className="view-body">
                {!themes.data && <p className="muted">No themes have been woven yet — weave them on the Garden page’s Themes view, and the ones that run through this project appear here.</p>}
                {themes.data && threadsFor(themes.data.structure.threads, entryById).length === 0 && <p className="muted">None of the garden’s current themes runs through two or more of this project’s entries yet.</p>}
                {threadsFor(themes.data?.structure.threads ?? [], entryById).map((t) => (
                  <section key={t.id} className="thread" id={`thread-${t.id}`}>
                    <h2>{t.title}</h2>
                    <p className="thread-intro">{t.intro}</p>
                    {t.mine.map((eid) => <EntryRow key={eid} entry={entryById.get(eid)!} data={data} anchor={`thread-${t.id}-${eid}`} onError={setError} showPath />)}
                    {t.others > 0 && <p className="muted" style={{ fontSize: '0.84rem' }}>+ {t.others} more entr{t.others === 1 ? 'y' : 'ies'} in this theme across the whole garden.</p>}
                  </section>
                ))}
              </div>
            )}
            {tab === 'sources' && <ProjectSources book={book} />}

            {tab !== 'sources' && book.quotes.length > 0 && (
              <section className="project-quotes">
                <h3 className="muted">Quotes for this project</h3>
                <FeaturedQuotes quotes={book.quotes.slice(0, 12)} />
                {book.quotes.length > 12 && <p className="muted" style={{ fontSize: '0.84rem' }}>+ {book.quotes.length - 12} more.</p>}
              </section>
            )}
            {tab !== 'sources' && annotated && looseNotes.length > 0 && (
              <section className="margin-cell unplaced">
                <h3 className="muted">More of your thinking for this project</h3>
                <div className="own-idea"><div className="own-idea-tag">mine</div>{looseNotes.slice(0, 60).map((n) => <NoteCard key={n.id} note={n} />)}</div>
              </section>
            )}
          </div>
        </div>
      )}
    </PageShell>
  );
}

function periodsFor(periods: { key: string; title: string; entryIds: string[] }[], inBook: Map<string, GardenEntry>) {
  return periods.map((x) => ({ ...x, entryIds: x.entryIds.filter((id) => inBook.has(id)) })).filter((x) => x.entryIds.length > 0);
}
/** The garden's woven themes that run through at least two of the project's entries. */
function threadsFor(threads: { id: string; title: string; intro: string; entryIds: string[] }[], inBook: Map<string, GardenEntry>) {
  return threads.map((t) => ({ ...t, mine: t.entryIds.filter((id) => inBook.has(id)), others: t.entryIds.filter((id) => !inBook.has(id)).length })).filter((t) => t.mine.length >= 2);
}

/** On each entry of the mini textbook: how it came to be in the project, and the way back to its place in the whole. */
function LinkBar({ entry, link, onError }: { entry: GardenEntry; link: ProjectLink | undefined; onError: (m: string | null) => void }) {
  const invalidate = useInvalidateGarden();
  const navigate = useNavigate();
  const act = (fn: () => Promise<unknown>) => { onError(null); void fn().then(invalidate).catch((e: Error) => onError(e.message)); };
  const inGarden = <button className="ghost link-bar-btn" title="See this entry in its place in the whole garden" onClick={() => navigate(`/?entry=${entry.id}`)}>↗ in the garden</button>;
  if (!link) return <div className="link-bar">{inGarden}</div>;
  if (link.status === 'suggested') {
    return (
      <div className="link-bar suggested">
        <span className="link-why">◇ The garden linked this{link.strength === 'core' ? ' (core)' : ''}{link.reason ? ` — ${link.reason}` : ''}</span>
        <span className="row">
          <button className="ghost link-bar-btn" onClick={() => act(() => api.keepLink(link.id))}>Keep</button>
          <button className="ghost link-bar-btn" onClick={() => act(() => api.dismissLink(link.id))}>Not this project</button>
          {inGarden}
        </span>
      </div>
    );
  }
  return (
    <div className="link-bar">
      <span className="link-why muted">{ORIGIN[link.origin]}{link.origin !== 'writer' && link.reason ? ` — ${link.reason}` : ''}</span>
      <span className="row">
        <button className="ghost link-bar-btn" title="Take it out of this project (it stays in the textbook, and the garden won't suggest it again)" onClick={() => act(() => api.dismissLink(link.id))}>Not this project</button>
        {inGarden}
      </span>
    </div>
  );
}

function ProjectHeader({ book, onError }: { book: ProjectBook; onError: (m: string | null) => void }) {
  const invalidate = useInvalidateGarden();
  const navigate = useNavigate();
  const p = book.project;
  const [renaming, setRenaming] = useState(false);
  const [editingBrief, setEditingBrief] = useState(false);
  const [brief, setBrief] = useState(p.briefMd);
  const [briefChanged, setBriefChanged] = useState(false);
  const [menu, setMenu] = useState(false);
  const save = (body: Parameters<typeof api.updateProject>[1]) => api.updateProject(p.id, body).then(invalidate).catch((e: Error) => onError(e.message));
  const about = book.sources.filter((s) => s.role === 'about');

  return (
    <div className="project-header">
      <div className="spread">
        {renaming ? (
          <input autoFocus defaultValue={p.title} className="alex-rename project-title-input"
            onBlur={(e) => { const v = e.target.value.trim(); setRenaming(false); if (v && v !== p.title) void save({ title: v }); }}
            onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); if (e.key === 'Escape') setRenaming(false); }} />
        ) : <h1 className="hero-title" onDoubleClick={() => setRenaming(true)} title="Double-click to rename">{p.title}</h1>}
        <div className="row">
          <select value={p.status} onChange={(e) => void save({ status: e.target.value as ProjectStatus })} title="Only active projects are checked when new material comes in">
            {(Object.keys(STATUS_LABEL) as ProjectStatus[]).map((s) => <option key={s} value={s}>{STATUS_LABEL[s]}</option>)}
          </select>
          <button className="ghost alex-more" onClick={() => setMenu((m) => !m)} aria-label="Project options">⋯</button>
        </div>
      </div>
      {menu && (
        <div className="alex-menu">
          <button className="ghost" onClick={() => { setRenaming(true); setMenu(false); }}>Rename</button>
          <button className="ghost" onClick={() => { setMenu(false); if (window.confirm(`Archive the project “${p.title}”?\n\nNothing in the textbook changes — only the project layer is put away. You can restore it from the Projects page.`)) void api.archiveProject(p.id).then(() => { invalidate(); navigate('/projects'); }).catch((e: Error) => onError(e.message)); }}>Archive…</button>
        </div>
      )}

      <div className="project-brief">
        {editingBrief ? (
          <>
            <textarea autoFocus value={brief} onChange={(e) => setBrief(e.target.value)} rows={6} placeholder="What the project is, in your own words." />
            <div className="row">
              <MicButton value={brief} onChange={setBrief} />
              <button onClick={() => { void save({ briefMd: brief }); setEditingBrief(false); setBriefChanged(brief.trim() !== p.briefMd.trim()); }}>Save</button>
              <button className="ghost" onClick={() => { setBrief(p.briefMd); setEditingBrief(false); }}>Cancel</button>
            </div>
          </>
        ) : p.briefMd.trim() ? (
          <div className="project-brief-text" onDoubleClick={() => setEditingBrief(true)} title="Double-click to edit"><Markdown text={p.briefMd} /></div>
        ) : <button className="ghost" onClick={() => setEditingBrief(true)}>+ Describe this project in your own words</button>}
        {!editingBrief && p.briefMd.trim() && <button className="ghost link-bar-btn" onClick={() => setEditingBrief(true)}>Edit description</button>}
        {briefChanged && (
          <p className="suggest-banner"><span>The description changed.</span> <button className="ghost" onClick={() => { setBriefChanged(false); void api.backRead(p.id).then(invalidate).catch((e: Error) => onError(e.message)); }}>Read the garden again with it</button> <button className="ghost" onClick={() => setBriefChanged(false)}>Not now</button></p>
        )}
      </div>

      {p.summaryMd.trim() && (
        <details className="project-summary">
          <summary>Summarised by the garden from your notes about this project</summary>
          <Markdown text={p.summaryMd} />
        </details>
      )}
      {about.length > 0 && <AboutNotes sources={about} onSummarise={() => void api.summariseProject(p.id).then(invalidate).catch((e: Error) => onError(e.message))} />}
    </div>
  );
}

/** Their own writing about the project, word for word (also placed in the margin, like all their writing). */
function AboutNotes({ sources, onSummarise }: { sources: ProjectBook['sources']; onSummarise: () => void }) {
  const [reading, setReading] = useState<string | null>(null);
  const text = useQuery({ queryKey: ['source', reading], queryFn: () => api.source(reading!), enabled: !!reading });
  return (
    <div className="own-idea project-about">
      <div className="own-idea-tag">mine</div>
      <div className="spread"><h4>Your notes about this project</h4><button className="ghost link-bar-btn" title="The garden re-reads these notes, rewrites its summary of the project, then reads the garden with it" onClick={onSummarise}>Summarise again</button></div>
      <ul className="source-list">
        {sources.map((s) => (
          <li key={s.id}>
            <button className="ghost" onClick={() => setReading(reading === s.id ? null : s.id)}>{reading === s.id ? '▾' : '▸'} {s.title}</button>
            <span className="muted"> {s.writtenOn ?? s.createdAt.slice(0, 10)}</span>
            {reading === s.id && <pre className="alex-raw">{text.data?.text ?? 'Loading…'}</pre>}
          </li>
        ))}
      </ul>
    </div>
  );
}

function ProjectSources({ book }: { book: ProjectBook }) {
  const [reading, setReading] = useState<string | null>(null);
  const text = useQuery({ queryKey: ['source', reading], queryFn: () => api.source(reading!), enabled: !!reading });
  if (book.sources.length === 0) return <p className="muted">Nothing has been tagged for this project yet. Tag material as you add it, or on the <Link to="/sources">Sources</Link> page.</p>;
  return (
    <div className="view-body">
      <p className="muted" style={{ fontSize: '0.86rem' }}>Everything tagged for this project, word for word. What the librarian filed from it, and the margin notes cut from it, are linked to the project automatically.</p>
      <ul className="source-list big">
        {book.sources.map((s) => (
          <li key={s.id}>
            <button className="ghost" onClick={() => setReading(reading === s.id ? null : s.id)}>{reading === s.id ? '▾' : '▸'} {s.folder ? `${s.folder} / ` : ''}{s.title}</button>
            <span className="muted"> {s.role === 'about' ? 'About the project' : s.kind === 'mine' ? 'Your writing' : s.kind === 'quotes' ? 'Quotes' : 'Research'} · {s.writtenOn ?? s.createdAt.slice(0, 10)} · {s.length.toLocaleString('en-GB')} characters</span>
            {reading === s.id && <pre className="alex-raw">{text.data?.text ?? 'Loading…'}</pre>}
          </li>
        ))}
      </ul>
    </div>
  );
}
