import { useState } from 'react';
import { api } from '../lib/api.ts';
import { useInvalidateGarden } from '../lib/hooks.ts';
import { Markdown } from './Markdown.tsx';
import type { MarginNote, OwnEntry } from '../../shared/types.ts';

const fmt = (d: string) => new Date(d).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });

/** One passage of the writer's own writing, shown word for word (the words are read live from the source it came from). */
export function NoteCard({ note }: { note: MarginNote }) {
  const invalidate = useInvalidateGarden();
  const [open, setOpen] = useState(false);
  const long = note.text.length > 420;
  return (
    <div className={`margin-note${note.stance === 'earlier' ? ' earlier' : ''}`}>
      <div className="margin-note-head">
        <span className="margin-gist">{note.gist}</span>
        <button className="ghost margin-x" title="Take this out of the margin (your writing stays in Sources)" onClick={() => { if (window.confirm('Take this note out of the margin?\n\nYour writing is not deleted — it stays in Sources.')) void api.archiveMargin(note.id).then(invalidate); }}>×</button>
      </div>
      <div className={`margin-text${long && !open ? ' clamp' : ''}`}><Markdown text={note.text} /></div>
      {long && <button className="ghost margin-more" onClick={() => setOpen((o) => !o)}>{open ? 'less' : 'more'}</button>}
      <div className="margin-meta muted">{fmt(note.date)} · {note.sourceTitle}{note.stance === 'earlier' ? ' · earlier thinking' : ''}</div>
    </div>
  );
}

/** The right-hand cell beside an entry. */
export function MarginCell({ notes }: { notes: MarginNote[] }) {
  if (notes.length === 0) return <div className="margin-cell empty" />;
  return <div className="margin-cell">{notes.map((n) => <NoteCard key={n.id} note={n} />)}</div>;
}

/** An idea of the writer's own that no textbook entry covers — kept beside the textbook, never inside it, so it is always plain what is theirs. */
export function OwnIdeaCard({ idea }: { idea: OwnEntry }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="own-idea">
      <div className="own-idea-tag">mine</div>
      <h4>{idea.title}</h4>
      {idea.gist && <p className="muted own-idea-gist">{idea.gist}</p>}
      <button className="ghost margin-more" onClick={() => setOpen((o) => !o)}>{open ? 'Hide' : `Read ${idea.notes.length} passage${idea.notes.length === 1 ? '' : 's'}`}</button>
      {open && idea.notes.map((n) => <NoteCard key={n.id} note={n} />)}
    </div>
  );
}
