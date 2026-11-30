import type { QuoteCandidate } from '../../shared/types.ts';

/**
 * Kindle's own `My Clippings.txt`: entries separated by `==========`, each a title line `Title (Author)`, a line
 * `- Your Highlight on page 12 | Location 234-236 | Added on …`, a blank line, then the text. A "Your Note" entry
 * is the writer's own note on the highlight at the same place; bookmarks carry no text and are skipped. Read by code, so a
 * quote is exactly the text Kindle stored.
 */

export function looksLikeClippings(text: string): boolean {
  return /\n={10}\s*\n/.test(text) && /^- Your (Highlight|Note|Bookmark)/m.test(text);
}

/** "Last, First" → "First Last"; "A; B" kept as is. */
const tidyAuthor = (a: string): string => {
  const parts = a.split(';').map((p) => p.trim()).filter(Boolean).map((p) => (/^[^,]+,[^,]+$/.test(p) ? p.split(',').map((x) => x.trim()).reverse().join(' ') : p));
  return parts.join('; ');
};

function splitTitle(line: string): { title: string; author: string } {
  const t = line.replace(/^﻿/, '').trim();
  const m = /^(.*)\(([^()]*)\)\s*$/.exec(t);
  return m ? { title: m[1]!.trim(), author: tidyAuthor(m[2]!) } : { title: t, author: '' };
}

/** "Location 234-236" → [234, 236]; "page 12" falls back to the page. */
function placeOf(meta: string): { from: number; to: number; label: string } | null {
  const loc = /Location\s+(\d+)(?:\s*-\s*(\d+))?/i.exec(meta);
  if (loc) return { from: Number(loc[1]), to: Number(loc[2] ?? loc[1]), label: `loc. ${loc[2] ? `${loc[1]}–${loc[2]}` : loc[1]}` };
  const page = /page\s+(\d+)/i.exec(meta);
  return page ? { from: Number(page[1]), to: Number(page[1]), label: `p. ${page[1]}` } : null;
}

export interface ClippingBook { title: string; author: string; quotes: QuoteCandidate[] }

export function parseClippings(text: string): ClippingBook[] {
  const raw = text.replace(/^﻿/, '').replace(/\r\n?/g, '\n');
  const books = new Map<string, ClippingBook & { places: ({ from: number; to: number } | null)[] }>();
  let pos = 0;
  for (const chunk of raw.split(/\n={10}[ \t]*(?:\n|$)/)) {
    const chunkStart = pos;
    pos += chunk.length + 1; // approximate: recomputed per entry below from the raw text
    const lines = chunk.split('\n');
    while (lines.length && !lines[0]!.trim()) lines.shift();
    if (lines.length < 2) continue;
    const { title, author } = splitTitle(lines[0]!);
    const meta = lines[1]!;
    const kind = /^- Your (Highlight|Note|Bookmark)/i.exec(meta)?.[1]?.toLowerCase();
    if (!kind || kind === 'bookmark') continue;
    const body = lines.slice(2).join('\n').trim();
    if (!body) continue;
    const key = `${title}\n${author}`;
    const book = books.get(key) ?? { title, author, quotes: [], places: [] };
    books.set(key, book);
    const place = placeOf(meta);
    if (kind === 'highlight') {
      if (body.length >= 12) { book.quotes.push({ text: body, author: author || null, work: title, locator: place?.label ?? null, category: 'books' }); book.places.push(place); }
    } else if (place) {
      // A note belongs to the highlight whose range contains its location (Kindle puts it at the highlight's end).
      let idx = -1;
      for (let i = book.quotes.length - 1; i >= 0; i -= 1) { const p = book.places[i]; if (p && place.from >= p.from && place.to <= p.to + 1 && !book.quotes[i]!.note) { idx = i; break; } }
      if (idx >= 0) {
        // Exact range of the note's words inside the file.
        const at = raw.indexOf(body, Math.max(0, chunkStart - 1));
        book.quotes[idx]!.note = { text: body, start: at, end: at + body.length };
      }
    }
  }
  return [...books.values()].map(({ places: _p, ...b }) => b);
}
