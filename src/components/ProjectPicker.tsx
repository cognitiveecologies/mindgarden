import { Link } from 'react-router-dom';
import { useProjects } from '../lib/hooks.ts';

/**
 * "For a project": chips to tag what is being added. Tagging is a layer — the material is still filed by domain like
 * everything else; it is only *also* linked to the projects chosen here. Renders nothing until there are projects.
 */
export function ProjectPicker({ value, onChange, label = 'For a project' }: { value: string[]; onChange: (ids: string[]) => void; label?: string }) {
  const { data: projects } = useProjects();
  const live = (projects ?? []).filter((p) => p.status !== 'done' || value.includes(p.id));
  if (!projects) return null;
  if (projects.length === 0) return <p className="muted project-picker-empty">Working on something? <Link to="/projects">Make a project</Link> and you can tag material for it here.</p>;
  const toggle = (id: string) => onChange(value.includes(id) ? value.filter((x) => x !== id) : [...value, id]);
  return (
    <div className="row wrap project-picker">
      <span className="muted">{label}</span>
      {live.map((p) => <button key={p.id} type="button" className={`chip project-chip${value.includes(p.id) ? ' on' : ''}`} aria-pressed={value.includes(p.id)} onClick={() => toggle(p.id)}>◇ {p.title}</button>)}
    </div>
  );
}
