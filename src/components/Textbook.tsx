import { useState, type ReactNode } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api } from '../lib/api.ts';
import { useInvalidateGarden } from '../lib/hooks.ts';
import { Markdown } from './Markdown.tsx';
import { Provenance } from './Provenance.tsx';
import { Evidence } from './quotes/Evidence.tsx';
import { MarginCell, OwnIdeaCard } from './Margin.tsx';
import { eraText } from '../../shared/era.ts';
import type { GardenEntry, GardenSection, MarginNote, OwnEntry, Quote } from '../../shared/types.ts';

export interface TextbookData {
  zoteroLoaded: boolean;
  sections: GardenSection[];
  entries: GardenEntry[];
  notesByEntry: Map<string, MarginNote[]>;
  ownBySection: Map<string | null, OwnEntry[]>;
  featured: Record<string, Quote[]>;
  annotated: boolean;
  highlightEntryId: string | null;
  /** The project layer, when there are projects: chips on entries, a highlighted project, and a project page's own controls. */
  layer?: ProjectLayer;
}

export interface ProjectLayer {
  /** Project id → title, for the live projects. */
  titles: Map<string, string>;
  byEntry: Record<string, string[]>;
  /** The project whose entries carry a coloured rule in the whole garden. */
  highlight: string | null;
  /** A project page's controls on each entry (the garden's mark, Keep / Not this project, ↗ in the garden). */
  entryExtra?: (entry: GardenEntry) => ReactNode;
  /** A project's mini textbook: the structure is the whole textbook's, so no "+ New domain" here. */
  mini?: boolean;
}

/** "Pastoral poetry › Clare" for a section id. */
export function pathOf(sections: GardenSection[], id: string): string {
  const byId = new Map(sections.map((s) => [s.id, s]));
  const parts: string[] = [];
  for (let cur = byId.get(id), guard = 0; cur && guard < 50; cur = cur.parentId ? byId.get(cur.parentId) : undefined, guard += 1) parts.unshift(cur.title);
  return parts.join(' › ');
}
const splitList = (s: string) => s.split(',').map((x) => x.trim()).filter(Boolean);

/** The Domains view: sections nested as the librarian (or the writer) organised them. Everything is editable by hand; nothing is ever deleted (Archive). */
export function DomainsView({ data }: { data: TextbookData }) {
  const roots = data.sections.filter((s) => s.parentId === null);
  const invalidate = useInvalidateGarden();
  const [error, setError] = useState<string | null>(null);
  const [addingTop, setAddingTop] = useState(false);
  const [title, setTitle] = useState('');
  const withMargin = data.annotated ? (data.ownBySection.get(null) ?? []) : [];
  return (
    <div className="alex-textbook">
      {error && <p className="arg-msg-error" style={{ padding: 0 }}>{error}</p>}
      {roots.map((s) => <SectionBlock key={s.id} section={s} depth={0} data={data} onError={setError} />)}
      {withMargin.length > 0 && <div className="margin-cell unplaced"><h4 className="muted">Ideas of mine without a section yet</h4>{withMargin.map((o) => <OwnIdeaCard key={o.id} idea={o} />)}</div>}
      {!data.layer?.mini && <div style={{ marginTop: '1.4rem' }}>
        {addingTop ? (
          <form className="row" onSubmit={(e) => { e.preventDefault(); if (title.trim()) void api.createSection(null, title.trim()).then(() => { setTitle(''); setAddingTop(false); invalidate(); }).catch((x: Error) => setError(x.message)); }}>
            <input autoFocus value={title} onChange={(e) => setTitle(e.target.value)} placeholder="New top-level domain…" />
            <button type="submit" disabled={!title.trim()}>Add</button>
            <button type="button" className="ghost" onClick={() => setAddingTop(false)}>Cancel</button>
          </form>
        ) : <button className="ghost" onClick={() => setAddingTop(true)}>+ New domain</button>}
      </div>}
    </div>
  );
}

function SectionBlock({ section, depth, data, onError }: { section: GardenSection; depth: number; data: TextbookData; onError: (m: string | null) => void }) {
  const invalidate = useInvalidateGarden();
  const [renaming, setRenaming] = useState(false);
  const [adding, setAdding] = useState(false);
  const [sub, setSub] = useState('');
  const [menu, setMenu] = useState(false);
  const kids = data.sections.filter((s) => s.parentId === section.id);
  const here = data.entries.filter((e) => e.sectionId === section.id);
  const Heading = (`h${Math.min(5, depth + 2)}`) as 'h2';
  const fail = (e: Error) => onError(e.message);
  const own = data.annotated ? (data.ownBySection.get(section.id) ?? []) : [];
  const quotes = data.featured[section.id] ?? [];
  const descendants = (() => { const out = new Set<string>([section.id]); for (let grew = true; grew;) { grew = false; for (const s of data.sections) if (s.parentId && out.has(s.parentId) && !out.has(s.id)) { out.add(s.id); grew = true; } } return out; })();

  return (
    <section className={`alex-section depth-${Math.min(depth, 3)}`} id={`section-${section.id}`}>
      <div className={data.annotated ? 'row-grid' : undefined}>
        <div>
          <div className="alex-section-head">
            {renaming ? (
              <input autoFocus defaultValue={section.title} className="alex-rename"
                onBlur={(e) => { const v = e.target.value.trim(); setRenaming(false); if (v && v !== section.title) void api.updateSection(section.id, { title: v }).then(invalidate).catch(fail); }}
                onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); if (e.key === 'Escape') setRenaming(false); }} />
            ) : <Heading onDoubleClick={() => setRenaming(true)} title="Double-click to rename">{section.title}</Heading>}
            <button className="ghost alex-more" onClick={() => setMenu((m) => !m)} aria-label="Section options">⋯</button>
          </div>
          {menu && (
            <div className="alex-menu">
              <button className="ghost" onClick={() => { setRenaming(true); setMenu(false); }}>Rename</button>
              <button className="ghost" onClick={() => { setAdding(true); setMenu(false); }}>Add a sub-section</button>
              <label className="row" style={{ fontSize: '0.8rem' }}>Move under
                <select value="" onChange={(e) => { const v = e.target.value; setMenu(false); if (v) void api.moveSection(section.id, v === '__top' ? null : v).then(invalidate).catch(fail); }}>
                  <option value="">…</option>
                  <option value="__top">(top level)</option>
                  {data.sections.filter((s) => !descendants.has(s.id)).map((s) => <option key={s.id} value={s.id}>{pathOf(data.sections, s.id)}</option>)}
                </select>
              </label>
              <button className="ghost" onClick={() => { setMenu(false); if (window.confirm(`Archive the section “${section.title}” with everything in it (${here.length} entr${here.length === 1 ? 'y' : 'ies'}, ${kids.length} sub-section${kids.length === 1 ? '' : 's'})?\n\nNothing is deleted — it all goes to the Archive, where you can restore it.`)) void api.archiveSection(section.id).then(invalidate).catch(fail); }}>Archive…</button>
            </div>
          )}
          {section.introMd.trim() && <div className="alex-intro"><Markdown text={section.introMd} /></div>}
        </div>
        {data.annotated && <div className="margin-cell">{own.map((o) => <OwnIdeaCard key={o.id} idea={o} />)}</div>}
      </div>

      {here.map((e) => <EntryRow key={e.id} entry={e} data={data} anchor={`entry-${e.id}`} onError={onError} />)}

      {quotes.length > 0 && <FeaturedQuotes quotes={quotes} />}

      {adding && (
        <form className="row" style={{ margin: '0.5rem 0' }} onSubmit={(e) => { e.preventDefault(); if (sub.trim()) void api.createSection(section.id, sub.trim()).then(() => { setSub(''); setAdding(false); invalidate(); }).catch(fail); }}>
          <input autoFocus value={sub} onChange={(e) => setSub(e.target.value)} placeholder={`A sub-section of “${section.title}”…`} />
          <button type="submit" disabled={!sub.trim()}>Add</button>
          <button type="button" className="ghost" onClick={() => setAdding(false)}>Cancel</button>
        </form>
      )}
      {kids.map((k) => <SectionBlock key={k.id} section={k} depth={depth + 1} data={data} onError={onError} />)}
    </section>
  );
}

export function FeaturedQuotes({ quotes }: { quotes: Quote[] }) {
  return (
    <aside className="featured-quotes">
      {quotes.map((q) => (
        <blockquote key={q.id}>
          <p>{q.text}</p>
          <footer>— <Link to={`/quotes?${new URLSearchParams({ ...(q.author ? { author: q.author } : {}), ...(q.work ? { work: q.work } : {}) })}`}>{[q.author, q.work].filter(Boolean).join(', ') || 'unknown'}</Link></footer>
        </blockquote>
      ))}
    </aside>
  );
}

/** An entry with the writer's margin beside it (when annotated). */
export function EntryRow({ entry, data, anchor, onError, showPath }: { entry: GardenEntry; data: TextbookData; anchor: string; onError: (m: string | null) => void; showPath?: boolean }) {
  const card = <EntryCard entry={entry} sections={data.sections} zoteroLoaded={data.zoteroLoaded} highlight={data.highlightEntryId === entry.id} anchor={anchor} onError={onError} showPath={showPath} layer={data.layer} />;
  if (!data.annotated) return card;
  return <div className="row-grid">{card}<MarginCell notes={data.notesByEntry.get(entry.id) ?? []} /></div>;
}

function EntryCard({ entry, sections, zoteroLoaded, highlight, anchor, onError, showPath, layer }: { entry: GardenEntry; sections: GardenSection[]; zoteroLoaded: boolean; highlight: boolean; anchor: string; onError: (m: string | null) => void; showPath?: boolean; layer?: ProjectLayer }) {
  const invalidate = useInvalidateGarden();
  const navigate = useNavigate();
  const inProjects = (layer?.byEntry[entry.id] ?? []).filter((id) => layer?.titles.has(id));
  const notYetIn = layer ? [...layer.titles].filter(([id]) => !inProjects.includes(id)) : [];
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState(entry.title);
  const [body, setBody] = useState(entry.bodyMd);
  const [authors, setAuthors] = useState(entry.authors.join(', '));
  const [concepts, setConcepts] = useState(entry.concepts.join(', '));
  const [sectionId, setSectionId] = useState(entry.sectionId);
  const fail = (e: Error) => onError(e.message);

  async function save() {
    onError(null);
    try {
      await api.updateEntry(entry.id, { title, bodyMd: body, authors: splitList(authors), concepts: splitList(concepts) });
      if (sectionId !== entry.sectionId) await api.moveEntry(entry.id, sectionId);
      setEditing(false);
      invalidate();
    } catch (e) { fail(e as Error); }
  }

  if (editing) {
    return (
      <article className="alex-entry editing" id={anchor}>
        <input value={title} onChange={(e) => setTitle(e.target.value)} className="alex-edit-title" />
        <textarea value={body} onChange={(e) => setBody(e.target.value)} rows={Math.min(24, Math.max(8, body.split('\n').length + 2))} />
        <label className="arg-field-label">Thinkers (comma-separated)</label>
        <input value={authors} onChange={(e) => setAuthors(e.target.value)} />
        <label className="arg-field-label">Concepts (comma-separated)</label>
        <input value={concepts} onChange={(e) => setConcepts(e.target.value)} />
        <label className="arg-field-label">Section</label>
        <select value={sectionId} onChange={(e) => setSectionId(e.target.value)}>{sections.map((s) => <option key={s.id} value={s.id}>{pathOf(sections, s.id)}</option>)}</select>
        <div className="row" style={{ marginTop: '0.6rem' }}>
          <button onClick={() => void save()} disabled={!title.trim() || !body.trim()}>Save</button>
          <button className="ghost" onClick={() => { setEditing(false); setTitle(entry.title); setBody(entry.bodyMd); setAuthors(entry.authors.join(', ')); setConcepts(entry.concepts.join(', ')); setSectionId(entry.sectionId); }}>Cancel</button>
        </div>
      </article>
    );
  }

  return (
    <article className={`alex-entry${highlight ? ' highlight' : ''}${layer?.highlight && inProjects.includes(layer.highlight) ? ' in-layer' : ''}`} id={anchor}>
      <div className="spread">
        <h3>{entry.title}</h3>
        <div className="row alex-entry-actions">
          {notYetIn.length > 0 && (
            <select className="add-to-project" value="" aria-label="Add to a project" onChange={(e) => { if (e.target.value) void api.linkToProject(e.target.value, 'entry', entry.id).then(invalidate).catch(fail); }}>
              <option value="">+ project…</option>
              {notYetIn.map(([id, title]) => <option key={id} value={id}>{title}</option>)}
            </select>
          )}
          <button className="ghost" onClick={() => setEditing(true)}>Edit</button>
          <button className="ghost" onClick={() => { if (window.confirm(`Archive “${entry.title}”?\n\nNothing is deleted — it goes to the Archive, where you can restore it.`)) void api.archiveEntry(entry.id).then(invalidate).catch(fail); }}>Archive…</button>
        </div>
      </div>
      {showPath && <div className="entry-path muted">{pathOf(sections, entry.sectionId)}</div>}
      <Markdown text={entry.bodyMd} />
      <div className="chip-row alex-chips">
        <span className="chip era-chip" title="When the idea happened">{eraText(entry)}</span>
        {entry.authors.map((a) => <span key={a} className="chip alex-author">{a}</span>)}
        {entry.concepts.map((c) => <span key={c} className="chip alex-concept">{c}</span>)}
        {!layer?.mini && inProjects.map((id) => <button key={id} className={`chip project-chip${layer?.highlight === id ? ' on' : ''}`} title="Open this project's textbook" onClick={() => navigate(`/projects/${id}`)}>◇ {layer!.titles.get(id)}</button>)}
      </div>
      {layer?.entryExtra?.(entry)}
      {entry.references.length > 0 && (
        <ul className="alex-refs">
          {entry.references.map((r, i) => (
            <li key={i} className={r.citekey ? 'ref verified' : 'ref'}>
              {zoteroLoaded && <span className={`ref-badge${r.citekey ? ' ok' : ' no'}`} title={r.citekey ? `Found in your Zotero library as @${r.citekey}` : 'Not found in your Zotero library. It may be real and just not in your library — or, in AI-written text, invented. Check before relying on it.'}>{r.citekey ? '✓ in Zotero' : '⚠ unverified'}</span>} {r.text}
            </li>
          ))}
        </ul>
      )}
      <Evidence entryId={entry.id} />
      <Provenance turnIds={entry.turnIds} />
    </article>
  );
}
