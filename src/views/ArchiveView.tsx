import { api } from '../lib/api.ts';
import { useArchived, useInvalidateGarden } from '../lib/hooks.ts';
import { PageShell } from '../components/PageShell.tsx';
import { Markdown } from '../components/Markdown.tsx';

/** Archived sections and entries. Nothing in the garden is ever deleted — "archive" is the only way anything leaves the textbook, and it can always be restored. */
export function ArchiveView() {
  const { data } = useArchived(true);
  const invalidate = useInvalidateGarden();
  const fail = (e: Error) => window.alert(e.message);
  return (
    <PageShell wide>
      <h1 className="hero-title">Archive</h1>
      <p className="hero-sub">Things you or the librarian took out of the textbook. Restore any of them.</p>
      {data && data.sections.length === 0 && data.entries.length === 0 && <p className="empty-state">Nothing archived.</p>}
      {data?.sections.map((s) => <div key={s.id} className="analysis-card spread"><span><strong>{s.title}</strong> <span className="muted">section</span></span><button className="ghost" onClick={() => void api.restoreSection(s.id).then(invalidate).catch(fail)}>Restore</button></div>)}
      {data?.entries.map((e) => (
        <div key={e.id} className="analysis-card">
          <div className="spread"><strong>{e.title}</strong><button className="ghost" onClick={() => void api.restoreEntry(e.id).then(invalidate).catch(fail)}>Restore</button></div>
          <Markdown text={e.bodyMd.slice(0, 500)} />
        </div>
      ))}
    </PageShell>
  );
}
