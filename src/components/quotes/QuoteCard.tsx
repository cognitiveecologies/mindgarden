import { useState } from 'react';
import { api } from '../../lib/api.ts';
import { useInvalidateGarden } from '../../lib/hooks.ts';
import type { Quote } from '../../../shared/types.ts';

const KIND_LABEL: Record<string, string> = { fiction: 'fiction', nonfiction: 'nonfiction', poetry: 'poetry', hybrid: 'hybrid', other: 'other' };

/**
 * One highlight, word for word. It says what its book is, why it was kept — for how it is written or for what it says
 * (click to flip it; your word then sticks) — and shows Claude's gloss (marked as Claude's) and your own note (marked mine).
 */
export function QuoteCard({ q, showWork = true, compact }: { q: Quote; showWork?: boolean; compact?: boolean }) {
  const invalidate = useInvalidateGarden();
  const [busy, setBusy] = useState(false);
  const flip = async () => {
    if (!q.role) return;
    setBusy(true);
    try { await api.setQuoteRole(q.id, q.role === 'craft' ? 'idea' : 'craft'); invalidate(); } finally { setBusy(false); }
  };
  return (
    <blockquote className={`quote-card hl ${q.role ?? 'unread'}${compact ? ' compact' : ''}`}>
      <p>{q.text}</p>
      {q.gloss && <div className="hl-gloss"><span className="by-claude" title="Written by Claude, not by you or the author">Claude</span> {q.gloss}</div>}
      {q.noteText && <div className="hl-note"><span className="mine">mine</span> {q.noteText}</div>}
      <footer>
        — {[q.author, showWork ? q.work : null, q.locator].filter(Boolean).join(', ') || 'unknown'}
        <span className="hl-chips">
          {q.workKind && <span className={`chip kind-chip ${q.workKind}`} title="What kind of writing this book is">{KIND_LABEL[q.workKind]}</span>}
          {q.role && (
            <button className={`chip role-chip ${q.role}`} disabled={busy} onClick={() => void flip()} title={`${q.roleSource === 'writer' ? 'Set by you. ' : q.roleSource === 'claude' ? 'Read by Claude. ' : 'Assumed from the book. '}Click to change.`}>
              {q.role === 'craft' ? '✎ for the writing' : '◆ for the idea'}{q.roleSource === 'writer' ? ' ·you' : ''}
            </button>
          )}
          {q.techniques?.map((t) => <span key={t} className="chip tech-chip">{t}</span>)}
          {q.concepts?.map((c) => <span key={c} className="chip concept-chip">{c}</span>)}
          {q.color && <span className={`hl-dot ${q.color}`} title={`Kindle highlight colour: ${q.color}`} />}
        </span>
      </footer>
    </blockquote>
  );
}
