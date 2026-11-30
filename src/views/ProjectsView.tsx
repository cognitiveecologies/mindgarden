import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { api } from '../lib/api.ts';
import { useInvalidateGarden, useProjects } from '../lib/hooks.ts';
import { PageShell } from '../components/PageShell.tsx';
import { MicButton } from '../components/MicButton.tsx';
import type { ProjectStatus, ProjectSummary } from '../../shared/types.ts';

export const STATUS_LABEL: Record<ProjectStatus, string> = { active: 'Active', resting: 'Resting', done: 'Done' };

/** The writer's projects. Each is a layer over the one textbook — its own mini textbook, still part of the whole. */
export function ProjectsView() {
  const { data: projects } = useProjects();
  const [adding, setAdding] = useState(false);
  return (
    <PageShell wide>
      <h1 className="hero-title">Projects</h1>
      <p className="hero-sub">Each project is a thread through the one textbook — not a separate pile. Its entries stay in their domains; a project's page gathers them into a mini textbook of their own.</p>
      {adding ? <NewProject onDone={() => setAdding(false)} /> : <button onClick={() => setAdding(true)}>+ New project</button>}
      {projects && projects.length === 0 && !adding && <p className="empty-state">No projects yet. Make one, then tag material for it as you add it — or let the garden find what already belongs.</p>}
      <div className="project-grid">
        {projects?.map((p) => <ProjectCard key={p.id} p={p} />)}
      </div>
      <ArchivedProjects />
    </PageShell>
  );
}

/** Archived projects — only the layer was put away; restoring brings every link back as it was. */
function ArchivedProjects() {
  const invalidate = useInvalidateGarden();
  const { data } = useQuery({ queryKey: ['projects', 'archived'], queryFn: api.archivedProjects });
  if (!data?.length) return null;
  return (
    <>
      <h4 className="muted" style={{ margin: '2rem 0 0.4rem' }}>Archived projects</h4>
      <ul className="source-list">{data.map((p) => <li key={p.id}>{p.title} <button className="ghost" onClick={() => void api.restoreProject(p.id).then(invalidate)}>Restore</button></li>)}</ul>
    </>
  );
}

function ProjectCard({ p }: { p: ProjectSummary }) {
  const bits = [
    p.entries && `${p.entries} entr${p.entries === 1 ? 'y' : 'ies'}`,
    p.ownIdeas && `${p.ownIdeas} idea${p.ownIdeas === 1 ? '' : 's'} of yours`,
    p.notes && `${p.notes} margin note${p.notes === 1 ? '' : 's'}`,
    p.quotes && `${p.quotes} quote${p.quotes === 1 ? '' : 's'}`,
    p.sources && `${p.sources} source${p.sources === 1 ? '' : 's'}`,
  ].filter(Boolean);
  return (
    <Link to={`/projects/${p.id}`} className={`project-card status-${p.status}`}>
      <div className="spread"><h3>{p.title}</h3><span className="chip project-status">{STATUS_LABEL[p.status]}</span></div>
      {(p.briefMd || p.summaryMd) && <p className="project-card-brief">{(p.briefMd || p.summaryMd).replace(/\s+/g, ' ').slice(0, 220)}{(p.briefMd || p.summaryMd).length > 220 ? '…' : ''}</p>}
      <p className="muted project-card-counts">{bits.length ? bits.join(' · ') : 'Nothing linked yet'}{p.words ? ` · ${p.words.toLocaleString('en-GB')} words` : ''}</p>
      {p.suggested > 0 && <p className="project-card-new">◇ {p.suggested} linked by the garden — keep or dismiss</p>}
    </Link>
  );
}

function NewProject({ onDone }: { onDone: () => void }) {
  const invalidate = useInvalidateGarden();
  const navigate = useNavigate();
  const [title, setTitle] = useState('');
  const [brief, setBrief] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function create() {
    setBusy(true); setError(null);
    try { const r = await api.createProject(title.trim(), brief); invalidate(); onDone(); navigate(`/projects/${r.project.id}`); }
    catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }
  return (
    <div className="card alex-paste-box">
      <input autoFocus value={title} onChange={(e) => setTitle(e.target.value)} placeholder="What the project is called" />
      <textarea value={brief} onChange={(e) => setBrief(e.target.value)} rows={5} placeholder="What it is, in your own words — what it is trying to make or find out, what it draws on. The garden uses this to recognise what belongs to it. (You can also add longer notes about the project later, from the Add page.)" />
      <div className="spread">
        <span className="muted" style={{ fontSize: '0.8rem' }}>{brief.trim() ? 'Once it is made, the garden reads itself for this project and links what it finds.' : 'Without a description, the garden waits until you add one (or tag material for it).'}</span>
        <div className="row">
          <MicButton value={brief} onChange={setBrief} />
          <button className="ghost" onClick={onDone}>Cancel</button>
          <button onClick={() => void create()} disabled={!title.trim() || busy}>Make the project</button>
        </div>
      </div>
      {error && <p className="arg-msg-error" style={{ padding: 0 }}>{error}</p>}
    </div>
  );
}
