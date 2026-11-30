import { useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { api } from '../lib/api.ts';
import { PageShell } from '../components/PageShell.tsx';
import { AllTab } from '../components/quotes/AllTab.tsx';
import { WritingTab } from '../components/quotes/WritingTab.tsx';
import { StrandsTab } from '../components/quotes/StrandsTab.tsx';
import { BooksTab } from '../components/quotes/BooksTab.tsx';
import { AddTab } from '../components/quotes/AddTab.tsx';

const TABS = [
  { id: 'all', label: 'All quotes', hint: 'Every highlight, with filters' },
  { id: 'writing', label: 'Writing I loved', hint: 'Passages kept for how they are written, grouped by technique' },
  { id: 'strands', label: 'Strands', hint: 'Threads running across fiction and nonfiction' },
  { id: 'books', label: 'Books', hint: 'What each book is, and what came of it' },
  { id: 'add', label: 'Add', hint: 'Paste quotes, or upload a folder of highlights' },
] as const;
type Tab = (typeof TABS)[number]['id'];

/**
 * The quote bank. A highlight is kept for one of two reasons — how it is written (usually fiction), or what it says (usually
 * nonfiction) — and the app reads each one to tell which: the first group feeds the writing-I-loved view, the second feeds the textbook.
 */
export function QuotesView() {
  const [params, setParams] = useSearchParams();
  const hasFilter = ['author', 'work', 'kind', 'role', 'technique', 'strand', 'color', 'hasNote', 'q'].some((k) => params.get(k));
  const tab = (TABS.find((t) => t.id === params.get('tab'))?.id ?? (hasFilter ? 'all' : 'all')) as Tab;
  const works = useQuery({ queryKey: ['works'], queryFn: api.works });
  const total = (works.data ?? []).reduce((n, w) => n + w.counts.total, 0);
  const go = (t: Tab) => setParams(t === 'all' ? {} : { tab: t }, { replace: true });

  return (
    <PageShell wide>
      <h1 className="hero-title">Quote bank</h1>
      <p className="hero-sub">{total.toLocaleString('en-GB')} highlights, kept word for word. Some you kept for the writing, some for the idea — the garden tells them apart, and treats them differently.</p>
      <div className="seg quote-tabs" role="tablist">{TABS.map((t) => <button key={t.id} role="tab" aria-selected={tab === t.id} className={tab === t.id ? 'on' : ''} title={t.hint} onClick={() => go(t.id)}>{t.label}</button>)}</div>
      <div style={{ marginTop: '1rem' }}>
        {tab === 'all' && <AllTab />}
        {tab === 'writing' && <WritingTab />}
        {tab === 'strands' && <StrandsTab />}
        {tab === 'books' && <BooksTab />}
        {tab === 'add' && <AddTab />}
      </div>
    </PageShell>
  );
}
