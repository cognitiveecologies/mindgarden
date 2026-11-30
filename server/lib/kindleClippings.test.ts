import { describe, expect, it } from 'vitest';
import { looksLikeClippings, parseClippings } from './kindleClippings.ts';

const CLIPPINGS = `The Window Ledger (Quill, Nora)
- Your Highlight on page 12 | Location 230-232 | Added on Monday, 3 March 2025 10:15:00

A window is a list that never finishes, and the looking is the ink.
==========
The Window Ledger (Quill, Nora)
- Your Note on page 12 | Location 232 | Added on Monday, 3 March 2025 10:16:10

Compare to the earlier chapter
==========
The Window Ledger (Quill, Nora)
- Your Bookmark on page 20 | Location 400 | Added on Monday, 3 March 2025 10:20:00


==========
Harbour (Tess Alder)
- Your Highlight on Location 88-89 | Added on Tuesday, 4 March 2025 08:00:00

I am telling you this so that you know how the boats were named.
==========
`;

describe('Kindle My Clippings', () => {
  it('is recognised', () => { expect(looksLikeClippings(CLIPPINGS)).toBe(true); expect(looksLikeClippings('just text')).toBe(false); });
  const books = parseClippings(CLIPPINGS);
  it('groups highlights by book, tidies "Last, First", and skips bookmarks', () => {
    expect(books.map((b) => [b.title, b.author, b.quotes.length])).toEqual([['The Window Ledger', 'Nora Quill', 1], ['Harbour', 'Tess Alder', 1]]);
  });
  it('keeps the highlight text exactly and its location', () => {
    expect(books[0]!.quotes[0]!.text).toBe('A window is a list that never finishes, and the looking is the ink.');
    expect(books[0]!.quotes[0]!.locator).toBe('loc. 230–232');
  });
  it('attaches a note to the highlight at the same location, with its exact range', () => {
    const q = books[0]!.quotes[0]!;
    expect(q.note!.text).toBe('Compare to the earlier chapter');
    expect(CLIPPINGS.slice(q.note!.start, q.note!.end)).toBe(q.note!.text);
    expect(books[1]!.quotes[0]!.note).toBeFalsy();
  });
});
