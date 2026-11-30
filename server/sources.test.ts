import { beforeEach, describe, expect, it } from 'vitest';
import { openDb, closeDb } from './db.ts';
import * as sources from './sources.ts';

beforeEach(() => { closeDb(); openDb(':memory:'); });

describe('sources', () => {
  it('keeps text word for word and stores the same text of the same kind once', () => {
    const a = sources.createSource({ kind: 'found', title: 'A', textMd: 'Exactly   this\n\ntext', origin: 'paste' });
    const b = sources.createSource({ kind: 'found', title: 'B', textMd: 'Exactly   this\n\ntext', origin: 'vault' });
    expect(a.created).toBe(true);
    expect(b.created).toBe(false);
    expect(b.source.id).toBe(a.source.id);
    expect(sources.getSourceText(a.source.id)).toBe('Exactly   this\n\ntext');
  });
  it('treats the same text of a different kind as different', () => {
    const a = sources.createSource({ kind: 'found', title: 'A', textMd: 'same', origin: 'paste' });
    const b = sources.createSource({ kind: 'mine', title: 'A', textMd: 'same', origin: 'paste' });
    expect(b.created).toBe(true);
    expect(b.source.id).not.toBe(a.source.id);
  });
  it('dates a source by when it was written, else when it was added', () => {
    const s = sources.createSource({ kind: 'mine', title: 'A', textMd: 'x', origin: 'paste', writtenOn: '2020-05-01' }).source;
    expect(sources.sourceDate(s)).toBe('2020-05-01');
    const t = sources.createSource({ kind: 'mine', title: 'B', textMd: 'y', origin: 'paste' }).source;
    expect(sources.sourceDate(t)).toBe(t.createdAt.slice(0, 10));
  });
});
