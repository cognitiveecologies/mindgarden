import { describe, expect, it } from 'vitest';
import { looksLikeReadwise, parseReadwise } from './readwise.ts';

const FILE = `# A Short Book of Tides

![rw-book-cover](https://example.com/c.jpg)

## Metadata
- Author: [[Edda Rowe]]
- Full Title: A Short Book of Tides
- Category: #books

## Highlights
A better tide table arrived only much later, in 1790, when the harbour office printed its own.



In it the clerk not only listed the hours of high water, but he also drew the curve.



ok
`;

// The shape of the real exports: a colour tag and a note sit under the highlight, after blank lines.
const WITH_NOTES = `# The Salt Orchard

## Metadata
- Author: [[Wren Calloway]]
- Full Title: The Salt Orchard
- Category: #books

## Highlights
The orchard stood in seawater twice a day. Nobody in the village thought this was strange. Salt.
    - Tags: [[orange]]


    - Note: The tide is the only clock in this book


Each gate along the shore had been painted a different green.
    - Tags: [[blue]]



The last highlight, which has neither a note nor a tag attached to it at all.
`;

describe('Readwise parsing', () => {
  it('recognises the export format', () => {
    expect(looksLikeReadwise(FILE)).toBe(true);
    expect(looksLikeReadwise('# Just a note\nhello')).toBe(false);
  });
  it('reads author, title and category, and strips the wikilink', () => {
    const b = parseReadwise(FILE);
    expect(b.title).toBe('A Short Book of Tides');
    expect(b.author).toBe('Edda Rowe');
    expect(b.category).toBe('books');
  });
  it('takes each highlight exactly as exported, and drops fragments too short to be a quote', () => {
    const b = parseReadwise(FILE);
    expect(b.quotes.map((q) => q.text)).toEqual([
      'A better tide table arrived only much later, in 1790, when the harbour office printed its own.',
      'In it the clerk not only listed the hours of high water, but he also drew the curve.',
    ]);
    expect(b.quotes.every((q) => q.author === 'Edda Rowe' && q.work === 'A Short Book of Tides')).toBe(true);
  });
  it('handles several authors', () => {
    const b = parseReadwise('# T\n\n## Metadata\n- Author: Nell Harrow;Otto P. Lind;\n- Full Title: Two Views of a Pond\n\n## Highlights\nA long enough highlight here.\n');
    expect(b.author).toBe('Nell Harrow;Otto P. Lind');
  });
});

describe('notes and colours under a highlight', () => {
  const b = parseReadwise(WITH_NOTES);
  it('never turns a note or a tag into a quote', () => {
    expect(b.quotes).toHaveLength(3);
    expect(b.quotes.some((q) => /Note:|Tags:/.test(q.text))).toBe(false);
  });
  it('attaches the note to the highlight above it, as theirs, with the exact range in the file', () => {
    const q = b.quotes[0]!;
    expect(q.note!.text).toBe('The tide is the only clock in this book');
    expect(WITH_NOTES.slice(q.note!.start, q.note!.end)).toBe(q.note!.text);
    expect(b.quotes[1]!.note).toBeUndefined();
  });
  it('keeps the Kindle highlight colour', () => {
    expect(b.quotes.map((q) => q.color)).toEqual(['orange', 'blue', undefined]);
  });
  it('reads a note that runs onto a second line', () => {
    const t = '# T\n\n## Metadata\n- Author: A B\n- Full Title: T\n\n## Highlights\nA highlight that is long enough.\n    - Note: first line\n      second line\n';
    const q = parseReadwise(t).quotes[0]!;
    expect(q.note!.text).toBe('first line\n      second line');
    expect(t.slice(q.note!.start, q.note!.end)).toBe(q.note!.text);
  });
});
