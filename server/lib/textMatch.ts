/**
 * Aggressive on purpose: strips everything but [a-z0-9] before comparing, because text that has been
 * through a PDF, a docx converter or a model rarely keeps its spacing, dashes or quote marks
 * character-for-character. A sanity check, not a forensic diff. (The same function the citation
 * checker uses — pdfText.ts re-exports this one.)
 */
export function normalizeForMatch(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]/g, '');
}

/**
 * Whether `excerpt` really occurs in `text` (ignoring spacing/punctuation/case). This is the guard
 * against a model "quoting" something its source never said: a search result is only shown if its
 * excerpt passes this against the chunk it claims to come from.
 */
export function excerptInText(text: string, excerpt: string): boolean {
  const needle = normalizeForMatch(excerpt);
  return needle.length >= 8 && normalizeForMatch(text).includes(needle);
}

/**
 * Where in `text` an excerpt sits, as character offsets into the *original* text (so the reader can
 * highlight it), found by matching on the normalized form and mapping back. Null if it isn't there.
 */
export function locateExcerpt(text: string, excerpt: string): { start: number; end: number } | null {
  const needle = normalizeForMatch(excerpt);
  if (needle.length < 8) return null;
  let hay = '';
  const map: number[] = [];
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]!.toLowerCase();
    if (ch.length === 1 && /[a-z0-9]/.test(ch)) { hay += ch; map.push(i); }
  }
  const at = hay.indexOf(needle);
  if (at === -1) return null;
  let start = map[at]!;
  let end = map[at + needle.length - 1]! + 1;
  // The match runs from the first letter to the last; take the punctuation and emphasis markers stuck to either edge (an opening quote or
  // `*`, a full stop or closing `*`) so the excerpt reads as written and never has a half-open `*italic` marker.
  while (start > 0 && /[*_“"‘'(\[]/.test(text[start - 1]!)) start -= 1;
  while (end < text.length && /[.,;:!?"”’')\]*_]/.test(text[end]!)) end += 1;
  return { start, end };
}
