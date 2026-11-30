import { useEffect, useState } from 'react';

export interface OutlineItem { id: string; title: string; depth: 0 | 1; /** Holds something of the project shown as a layer. */ marked?: boolean }

/** The small outline column on the left: click to jump, and it follows the reading position. */
export function Outline({ items }: { items: OutlineItem[] }) {
  const [active, setActive] = useState<string | null>(null);

  useEffect(() => {
    const els = items.map((i) => document.getElementById(i.id)).filter((e): e is HTMLElement => !!e);
    if (els.length === 0) return;
    const visible = new Map<string, number>();
    const io = new IntersectionObserver((entries) => {
      for (const e of entries) { if (e.isIntersecting) visible.set(e.target.id, e.boundingClientRect.top); else visible.delete(e.target.id); }
      const top = [...visible].sort((a, b) => a[1] - b[1])[0];
      if (top) setActive(top[0]);
    }, { rootMargin: '-70px 0px -65% 0px' });
    els.forEach((e) => io.observe(e));
    return () => io.disconnect();
  }, [items]);

  return (
    <nav className="outline" aria-label="Outline">
      {items.map((i) => (
        <button key={i.id} className={`d${i.depth}${active === i.id ? ' active' : ''}${i.marked ? ' marked' : ''}`} onClick={() => document.getElementById(i.id)?.scrollIntoView({ behavior: 'smooth', block: 'start' })}>{i.title}</button>
      ))}
    </nav>
  );
}

export function sectionOutline(sections: { id: string; parentId: string | null; title: string }[], maxDepth = 1, marked?: Set<string>): OutlineItem[] {
  const out: OutlineItem[] = [];
  const walk = (parent: string | null, depth: number) => {
    for (const s of sections.filter((x) => x.parentId === parent)) {
      out.push({ id: `section-${s.id}`, title: s.title, depth: Math.min(depth, 1) as 0 | 1, marked: marked?.has(s.id) });
      if (depth < maxDepth) walk(s.id, depth + 1);
    }
  };
  walk(null, 0);
  return out;
}
