import { describe, it, expect } from 'vitest';
import { matchReference, surname, type SourceRow } from './referenceMatch.ts';

const lib: SourceRow[] = [
  { citekey: 'thoreau2007', title: 'The Maine Woods: Ktaadn, Chesuncook and the Allegash', creators: 'Thoreau', year: '2007' },
  { citekey: 'burroughs2007', title: 'Birds and poets: with other papers', creators: 'Burroughs', year: '2007' },
  { citekey: 'aesop2004', title: 'Fables', creators: 'Aesop', year: '2004' },
  { citekey: 'taylor2007', title: 'The Public Garden', creators: 'Taylor', year: '2007' },
  { citekey: 'taylor1989', title: 'Notes from a Greenhouse: The Making of a Border', creators: 'Taylor', year: '1989' },
];

describe('surname', () => {
  it('handles the usual forms of a name', () => {
    expect(surname('Henry Thoreau')).toBe('thoreau');
    expect(surname('Thoreau, Henry')).toBe('thoreau');
    expect(surname('H. Thoreau')).toBe('thoreau');
    expect(surname('Thoreau')).toBe('thoreau');
    expect(surname('Jean-Paul Sartre')).toBe('sartre');
  });
});

describe('matchReference', () => {
  it('verifies a short form of a long title, with the author', () => {
    expect(matchReference({ author: 'Henry Thoreau', title: 'The Maine Woods', year: '2007' }, lib)?.citekey).toBe('thoreau2007');
  });

  it('verifies despite a wrong or missing year when the title and author are strong (editions differ)', () => {
    expect(matchReference({ author: 'Henry Thoreau', title: 'The Maine Woods', year: '2010' }, lib)?.citekey).toBe('thoreau2007');
    expect(matchReference({ author: null, title: 'Birds and poets', year: null }, lib)?.citekey).toBe('burroughs2007');
  });

  it('rejects a real-sounding title by the wrong author (a classic invented attribution)', () => {
    expect(matchReference({ author: 'Judith Butler', title: 'The Maine Woods', year: '2007' }, lib)).toBeNull();
  });

  it('rejects a title that is not in the library, however plausible', () => {
    expect(matchReference({ author: 'Henry Thoreau', title: 'Posthuman Performativity Revisited', year: '2003' }, lib)).toBeNull();
    expect(matchReference({ author: 'Charles Taylor', title: 'The Politics of Recognition Reconsidered', year: '1994' }, lib)).toBeNull();
  });

  it('matches a one-word title only when it is distinctive and the author agrees', () => {
    expect(matchReference({ author: 'Aesop', title: 'Fables', year: null }, lib)?.citekey).toBe('aesop2004');
    expect(matchReference({ author: 'Kafka', title: 'Metamorphosis', year: null }, lib)).toBeNull();
  });

  it('with no title, needs an author and year that point at exactly one source', () => {
    expect(matchReference({ author: 'Taylor', title: null, year: '1989' }, lib)?.citekey).toBe('taylor1989');
    expect(matchReference({ author: 'Taylor', title: null, year: '2000' }, lib)).toBeNull();
    const two = [...lib, { citekey: 'taylor2007b', title: 'Another', creators: 'Taylor', year: '2007' }];
    expect(matchReference({ author: 'Taylor', title: null, year: '2007' }, two)).toBeNull(); // ambiguous: don't guess
  });

  it('gives up on a bare author', () => {
    expect(matchReference({ author: 'Thoreau', title: null, year: null }, lib)).toBeNull();
  });
});
