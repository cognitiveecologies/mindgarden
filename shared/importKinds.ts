import type { ImportKindChoice } from './types.ts';

/**
 * What a folder of an Obsidian vault is most likely to be, from its name. Only a starting point — the Import page shows
 * every folder with its suggested kind and the writer can change any of them before anything runs.
 *  - found  → condensed into the textbook by the librarian
 *  - mine   → their own writing, placed in the margin
 *  - quotes → other people's words, kept word for word in the quote bank
 *  - skip   → left out
 */
export function defaultKindFor(folder: string): ImportKindChoice {
  const f = folder.toLowerCase();
  if (/readwise|highlight|quote/.test(f)) return 'quotes';
  if (/template|attachment|^files?$|\bfiles?\b|zotero/.test(f)) return 'skip';
  if (/essay|on writing|thought|journal|diary|my writing|reflection/.test(f)) return 'mine';
  return 'found';
}

export const IMPORT_EXTENSIONS = ['md', 'markdown', 'txt', 'docx', 'pdf', 'vtt', 'srt'] as const;

/**
 * The project a folder most likely belongs to: one whose name appears in the folder's name (or the other way round,
 * for a short folder name like "Survey" under a project "Tide Pool Survey"). Only a suggestion — the Import page shows it
 * and the writer can change it.
 */
export function defaultProjectFor(folder: string, projects: { id: string; title: string }[]): string | null {
  const f = folder.toLowerCase().replace(/[_-]+/g, ' ').trim();
  if (!f) return null;
  const hit = projects.find((p) => f.includes(p.title.toLowerCase().trim()))
    ?? projects.find((p) => f.length >= 4 && p.title.toLowerCase().split(/\s+/).includes(f));
  return hit?.id ?? null;
}
