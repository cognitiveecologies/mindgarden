import type { GardenEntry, GardenSection } from '../../shared/types.ts';

/** The whole textbook as one markdown file: sections as headings, entries beneath, each with its thinkers and sources. */
export function buildTextbookMarkdown(sections: GardenSection[], entries: GardenEntry[]): string {
  const kids = new Map<string | null, GardenSection[]>();
  for (const s of sections) kids.set(s.parentId, [...(kids.get(s.parentId) ?? []), s]);
  const out: string[] = ['# The Mind Garden', ''];
  const walk = (s: GardenSection, depth: number) => {
    out.push(`${'#'.repeat(Math.min(6, depth + 2))} ${s.title}`, '');
    if (s.introMd.trim()) out.push(s.introMd.trim(), '');
    for (const e of entries.filter((x) => x.sectionId === s.id)) {
      out.push(`${'#'.repeat(Math.min(6, depth + 3))} ${e.title}`, '', e.bodyMd.trim(), '');
      if (e.authors.length) out.push(`*Thinkers: ${e.authors.join(', ')}*`, '');
      if (e.references.length) out.push('Sources:', ...e.references.map((r) => `- ${r.text}`), '');
    }
    for (const c of kids.get(s.id) ?? []) walk(c, depth + 1);
  };
  for (const r of kids.get(null) ?? []) walk(r, 0);
  return out.join('\n');
}
