import { normalizeText } from './docIngest.ts';

/**
 * Getting an Obsidian note ready to be read: frontmatter taken out (and its
 * date kept), `[[wikilinks]]` turned into plain words, embeds, comments and
 * image links dropped. What is left is the note's own text, nothing else.
 */

export interface CleanedNote { textMd: string; writtenOn: string | null; tags: string[] }

const DATE = /^\s*(?:created|date|created_at|written|day)\s*:\s*["']?(\d{4}-\d{2}-\d{2})/im;

export function cleanObsidian(raw: string): CleanedNote {
  let text = raw.replace(/^﻿/, '').replace(/\r\n?/g, '\n');
  let writtenOn: string | null = null;
  let tags: string[] = [];
  const fm = /^---\n([\s\S]*?)\n---\s*(?:\n|$)/.exec(text);
  if (fm) {
    writtenOn = DATE.exec(fm[1]!)?.[1] ?? null;
    const t = /^\s*tags\s*:\s*(.*)$/im.exec(fm[1]!)?.[1] ?? '';
    tags = [...t.matchAll(/[\w/-]+/g)].map((m) => m[0]).filter((x) => x !== 'tags');
    text = text.slice(fm[0].length);
  }
  text = text
    .replace(/%%[\s\S]*?%%/g, '')                       // Obsidian comments
    .replace(/!\[\[[^\]]*\]\]/g, '')                    // embedded files and notes
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')               // images
    .replace(/\[\[([^\]|#]+)(?:#[^\]|]*)?\|([^\]]+)\]\]/g, '$2') // [[note|shown]]
    .replace(/\[\[([^\]|#]+)(?:#([^\]|]*))?\]\]/g, (_m, a: string, b?: string) => (b ? `${a} (${b})` : a)); // [[note]]
  return { textMd: normalizeText(text), writtenOn, tags };
}

/** A note with this little text has nothing to learn from (a stub, a template, an index of links). */
export const MIN_NOTE_CHARS = 60;

/** A date from a file's modified time, as YYYY-MM-DD. */
export const dayOf = (ms: number): string | null => (Number.isFinite(ms) && ms > 0 ? new Date(ms).toISOString().slice(0, 10) : null);
