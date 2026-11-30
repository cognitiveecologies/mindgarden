import type { QuoteCandidate } from '../../shared/types.ts';

/**
 * Readwise's Obsidian export: a title, a `## Metadata` list (Author as `[[Name]]`, Full Title, Category) and
 * `## Highlights` — each highlight a paragraph, separated by blank lines. Under a highlight Readwise may add indented
 * metadata lines — `- Tags: [[orange]]` (the Kindle highlight colour) and `- Note: …` (The writer's own note). Those belong to the
 * highlight above them: they are NOT quotes, and the note is theirs, not the author's.
 *
 * Parsed by code, no Claude involved, so every quote is exactly the highlight as exported. A note records its exact
 * character range in the file, so the margin can point at it without copying.
 */

export interface ReadwiseBook { title: string; author: string | null; category: string | null; quotes: QuoteCandidate[] }

const stripLinks = (s: string) => s.replace(/\[\[([^\]|]+)(?:\|[^\]]+)?\]\]/g, '$1').replace(/;\s*$/, '').trim();

export function looksLikeReadwise(text: string): boolean {
  return /^## Metadata\s*$/m.test(text) && /^## Highlights\s*$/m.test(text);
}

const META_LINE = /^[ \t]*- (Note|Tags|Tag):[ \t]*(.*)$/;

export function parseReadwise(text: string, fallbackTitle = 'Untitled'): ReadwiseBook {
  const raw = text.replace(/\r\n?/g, '\n');
  const h1 = raw.split('\n').find((l) => /^# /.test(l));
  const meta = (key: string): string | null => {
    const m = new RegExp(`^- ${key}:\\s*(.+)$`, 'mi').exec(raw);
    return m ? stripLinks(m[1]!) : null;
  };
  const title = meta('Full Title') ?? (h1 ? h1.replace(/^# /, '').trim() : fallbackTitle);
  const author = meta('Author');
  const category = meta('Category')?.replace(/^#/, '') ?? null;

  const header = /^## Highlights[ \t]*\n?/m.exec(raw);
  if (!header) return { title, author, category, quotes: [] };
  const bodyStart = header.index + header[0].length;
  const rest = raw.slice(bodyStart);
  const next = rest.search(/^## /m); // a later "## " section ends the highlights
  const body = next === -1 ? rest : rest.slice(0, next);

  const quotes: QuoteCandidate[] = [];
  const blockRe = /\S[^\n]*(?:\n(?![ \t]*\n)[^\n]*)*/g; // a block = lines up to the next blank line
  let m: RegExpExecArray | null;
  while ((m = blockRe.exec(body))) {
    const blockStart = bodyStart + m.index;
    const lines = m[0].split('\n');
    const offsets: number[] = []; let at = blockStart;
    for (const l of lines) { offsets.push(at); at += l.length + 1; }
    // The highlight is the lines before the first metadata line; a block that starts with metadata belongs to the highlight above.
    const firstMeta = lines.findIndex((l) => META_LINE.test(l));
    const textEnd = firstMeta === -1 ? lines.length : firstMeta;
    const t = lines.slice(0, textEnd).join('\n').trim();
    let target: QuoteCandidate | undefined = quotes[quotes.length - 1];
    if (textEnd > 0) {
      if (t.length >= 12) { quotes.push({ text: t, author, work: title, locator: null, category }); target = quotes[quotes.length - 1]; }
      else target = undefined; // a fragment too short to be a quote: whatever hangs under it has nothing to attach to
    }
    if (!target || firstMeta === -1) continue;
    let noteFrom = -1; let noteTo = -1;
    for (let i = firstMeta; i < lines.length; i += 1) {
      const line = lines[i]!;
      const mm = META_LINE.exec(line);
      if (mm) {
        noteFrom = -1;
        if (mm[1] === 'Note') {
          const value = mm[2]!;
          if (value.trim()) { noteFrom = offsets[i]! + line.indexOf(value, line.indexOf('Note:') + 5); noteTo = noteFrom + value.trimEnd().length; }
        } else {
          const colour = /\[\[([^\]]+)\]\]/.exec(mm[2]!)?.[1] ?? mm[2]!.trim();
          if (colour) target.color = colour.toLowerCase();
        }
      } else if (noteFrom !== -1 && line.trim()) {
        noteTo = offsets[i]! + line.trimEnd().length; // a note that runs onto the next line
      }
      if (noteFrom !== -1) target.note = { text: raw.slice(noteFrom, noteTo), start: noteFrom, end: noteTo };
    }
  }
  return { title, author, category, quotes };
}
