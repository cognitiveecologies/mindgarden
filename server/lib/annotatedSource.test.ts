import { describe, expect, it } from 'vitest';
import type { AiClient } from '../agents/oneshot.ts';
import { looksLikeAnnotated, parseAnnotated, splitBlocks } from './annotatedSource.ts';

const FILE = `2025-07-24
Status: #seed

## Metadata
- Author: [[Ida Fenn]]
- Full Title: Lichen Hours
- Category: #books

## Highlights

# Lichen Hours -- Ida Fenn

Lichens colour the stone, hold the damp, feed the snails and outlast the wall they grow on.

> A fine list of small verbs.

[[fun fact]]: Some lichens on the north wall are older than the building they are growing on.
> Both of these show a link to [[slow growth]].
> A second line of the same comment.

A lichen is a patient arrangement between two very different lives.

My own thought: what would a calendar kept by a wall look like?

> **Crustose vs. foliose** is a common distinction. Here is a clear breakdown of both forms.

### 1. **Historical Context**

- **Survey method**: Common in the 1830s.

---

![[a picture.png]]

### references
Not a highlight at all, just a reference list.
`;

/** Claude's reading of the pieces, by number: c1..c4 plain paragraphs, n1..n3 comments, in file order. */
const fake = (answer: { bookWords: string[]; writersComments: string[] }): AiClient => ({
  text: async () => '',
  json: async <T>() => answer as T,
});

describe('annotated source files', () => {
  it('recognises hand-worked Readwise files and leaves plain ones to the Readwise parser', () => {
    expect(looksLikeAnnotated(FILE)).toBe(true);
    expect(looksLikeAnnotated('## Metadata\n- Full Title: T\n\n## Highlights\nJust a highlight long enough.\n    - Tags: [[orange]]\n')).toBe(false);
    expect(looksLikeAnnotated('## Metadata\n- Full Title: T\n\n## Highlights\nJust a highlight long enough.\n\n### references\n')).toBe(false);
  });

  it('splits into blocks with exact ranges and stops at the references', () => {
    const { blocks } = splitBlocks(FILE);
    expect(blocks.some((b) => /Not a highlight/.test(b.text))).toBe(false);
    for (const b of blocks.filter((x) => x.kind !== 'structure')) {
      const slice = FILE.slice(b.start, b.end);
      expect(slice.replace(/^[ \t]*>[ \t]?/gm, '').trim()).toBe(b.text);
    }
    const whys = blocks.filter((b) => b.kind === 'structure').map((b) => b.why);
    expect(whys).toEqual(expect.arrayContaining(['heading', 'list', 'rule', 'image']));
  });

  it('files the book as quotes, their comments as notes under them, and leaves pasted text out', async () => {
    // plain paragraphs in order: c1 Lichens…, c2 fun-fact (label), c3 A lichen…, c4 "My own thought"; comments: n1, n2 (2 lines), n3 Crustose
    const book = await parseAnnotated(FILE, fake({ bookWords: ['c1', 'c2', 'c3'], writersComments: ['n1', 'n2', 'c4'] }));
    expect(book.title).toBe('Lichen Hours');
    expect(book.author).toBe('Ida Fenn');
    expect(book.quotes.map((q) => q.text.slice(0, 20))).toEqual(['Lichens colour the s', 'Some lichens on the ', 'A lichen is a patien']);
    expect(book.quotes[1]!.text.startsWith('[[')).toBe(false); // their label is not the author's words
    expect(FILE).toContain(book.quotes[1]!.text); // still an exact slice of the file
    expect(book.quotes[0]!.note!.text).toBe('A fine list of small verbs.');
    expect(book.quotes[1]!.note!.text).toContain('A second line');
    expect(FILE.slice(book.quotes[0]!.note!.start, book.quotes[0]!.note!.end)).toBe('A fine list of small verbs.');
    expect(book.quotes[2]!.note!.text).toContain('calendar kept'); // their unmarked comment hangs under the highlight above
    expect(book.quotes.every((q) => !/Crustose/.test(q.text) && !/Crustose/.test(q.note?.text ?? ''))).toBe(true);
    expect(book.report.leftOut.commentsPasted).toBe(1);
  });

  it('ignores invented ids and leaves out anything Claude does not confirm', async () => {
    const book = await parseAnnotated(FILE, fake({ bookWords: ['c1', 'c99'], writersComments: ['n7'] }));
    expect(book.quotes).toHaveLength(1);
    expect(book.quotes[0]!.note).toBeUndefined();
    expect(book.report.leftOut.pasted).toBe(3);
  });

  it('keeps a comment that follows chatbot text as an orphan rather than hanging it on the wrong quote', async () => {
    const raw = `## Metadata\n- Full Title: T\n\n## Highlights\n\nA real highlight from the book itself.\n\n### Chatbot heading\n\n> the writer reacts to what the chatbot said.\n`;
    const book = await parseAnnotated(raw, fake({ bookWords: ['c1'], writersComments: ['n1'] }));
    expect(book.quotes[0]!.note).toBeUndefined();
    expect(book.orphanNotes.map((o) => o.text)).toEqual(['the writer reacts to what the chatbot said.']);
  });
});
