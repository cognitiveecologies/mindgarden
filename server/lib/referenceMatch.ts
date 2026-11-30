/**
 * Checking a reference against the user's Zotero library. AI-written text is
 * confident about sources that do not exist — a plausible author, a plausible
 * title, a plausible year — so Alexandria never takes a reference on the
 * model's word. The librarian *reports* the references it kept; this code
 * decides, from the mirrored library, which are real ("verified", with the
 * citekey to cite) and which are not in their library ("unverified", flagged on
 * the entry). Not being in their library doesn't make a reference false — only
 * unconfirmed here — and the wording everywhere says exactly that.
 *
 * Pure: takes the library's rows, so it is tested without a database.
 */

export interface SourceRow { citekey: string; title: string; creators: string; year: string | null }
export interface RefQuery { author: string | null; title: string | null; year: string | null }

const STOP = new Set('the and of a an in on to for with from by at as or is are was were its his their their our this that these those into about'.split(' '));

const words = (s: string): string[] => (s.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').match(/[a-z0-9]+/g) ?? []);
const titleTokens = (s: string): string[] => words(s).filter((w) => w.length > 2 && !STOP.has(w));

/** The surname of "Henry Thoreau", "Thoreau, Henry", "H. Thoreau" or "Thoreau" (the library's own summary is "Thoreau"). */
export function surname(author: string): string {
  const a = author.trim();
  if (a.includes(',')) return words(a.split(',')[0]!).join('');
  const parts = words(a);
  return parts[parts.length - 1] ?? '';
}

function authorMatches(query: string, creators: string): boolean {
  const s = surname(query);
  return s.length >= 3 && words(creators).includes(s);
}

/**
 * The library source this reference refers to, or null. A title match needs
 * nearly all of the reference's significant words to appear in the library's
 * title (so "The Maine Woods" matches the full subtitled title),
 * and — when an author is given — the surname to match. With no usable title,
 * an author and year must identify exactly one source. A year that differs
 * does not reject a strong title match (editions and translations differ).
 */
export function matchReference(ref: RefQuery, library: SourceRow[]): SourceRow | null {
  const t = ref.title ? titleTokens(ref.title) : [];

  if (t.length >= 2 || (t.length === 1 && t[0]!.length >= 6)) {
    let best: { row: SourceRow; score: number } | null = null;
    for (const row of library) {
      const rt = new Set(titleTokens(row.title));
      if (rt.size === 0) continue;
      const overlap = t.filter((w) => rt.has(w)).length;
      const containment = overlap / t.length;
      if (containment < 0.8 || (t.length > 1 && overlap < 2)) continue;
      if (ref.author && !authorMatches(ref.author, row.creators)) continue;
      const score = containment + overlap / Math.max(rt.size, t.length) * 0.5 + (ref.year && row.year === ref.year ? 0.2 : 0);
      if (!best || score > best.score) best = { row, score };
    }
    if (best) return best.row;
  }

  if (ref.author && ref.year) {
    const candidates = library.filter((r) => authorMatches(ref.author!, r.creators) && r.year === ref.year);
    if (candidates.length === 1) return candidates[0]!;
  }
  return null;
}
