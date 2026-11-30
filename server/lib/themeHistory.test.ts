import { beforeEach, describe, expect, it } from 'vitest';
import { openDb, closeDb } from '../db.ts';
import { saveThemes, currentThemes, themeVersions, restoreThemes } from './views.ts';

beforeEach(() => { closeDb(); openDb(':memory:'); });
const weave = (n: number) => ({ threads: Array.from({ length: n }, (_, i) => ({ id: `t${i}`, title: `T${i}`, intro: '', entryIds: ['a', 'b'], ownEntryIds: [] })) });

describe('theme weave history', () => {
  it('keeps every weave, newest current, and can bring an older one back', async () => {
    saveThemes(weave(2));
    await new Promise((r) => setTimeout(r, 5));
    saveThemes(weave(5));
    const v = themeVersions();
    expect(v.map((x) => x.threads)).toEqual([5, 2]);
    expect(v[0]!.current).toBe(true);
    restoreThemes(v[1]!.id);
    expect(currentThemes()!.structure.threads).toHaveLength(2);
    expect(themeVersions()).toHaveLength(2);
    expect(themeVersions().filter((x) => x.current)).toHaveLength(1);
  });
  it('refuses a weave that does not exist', () => { expect(() => restoreThemes('nope')).toThrow(/No such weave/); });
});
