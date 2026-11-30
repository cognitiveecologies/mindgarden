import { describe, expect, it } from 'vitest';
import { cleanObsidian, dayOf } from './vaultClean.ts';
import { defaultKindFor } from '../../shared/importKinds.ts';

describe('cleaning an Obsidian note', () => {
  it('takes out frontmatter and keeps its date and tags', () => {
    const c = cleanObsidian('---\ncreated: 2023-04-02\ntags: [pastoral, body]\n---\n# Note\nBody text.');
    expect(c.writtenOn).toBe('2023-04-02');
    expect(c.tags).toEqual(['pastoral', 'body']);
    expect(c.textMd).toBe('# Note\nBody text.');
  });
  it('turns wikilinks into plain words and drops embeds, images and comments', () => {
    const c = cleanObsidian('See [[Clare]] and [[Body schema|the schema]] and [[Note#Heading]].\n![[diagram.png]]\n![alt](x.png)\n%%private%% kept');
    expect(c.textMd).toBe('See Clare and the schema and Note (Heading).\n\n kept');
  });
  it('leaves a note with no frontmatter alone', () => {
    expect(cleanObsidian('Just text.').textMd).toBe('Just text.');
    expect(cleanObsidian('Just text.').writtenOn).toBeNull();
  });
  it('turns a modified time into a day', () => {
    expect(dayOf(Date.UTC(2024, 0, 5))).toBe('2024-01-05');
    expect(dayOf(0)).toBeNull();
  });
});

describe('what a folder is probably for', () => {
  it.each([
    ['Highlights', 'quotes'], ['Essays', 'mine'], ['On Writing', 'mine'], ['Thoughts', 'mine'],
    ['Journal', 'mine'], ['Articles', 'found'], ['Tags', 'found'], ['Reading notes', 'found'], ['Templates', 'skip'], ['Files', 'skip'],
  ])('%s → %s', (name, kind) => { expect(defaultKindFor(name)).toBe(kind); });
});
