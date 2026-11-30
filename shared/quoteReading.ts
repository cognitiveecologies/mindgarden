/**
 * How a highlight is understood. Two independent judgements, each checkable and overridable by the writer:
 *  - the WORK's kind (fiction / nonfiction / poetry / hybrid / other), and
 *  - the highlight's ROLE: `craft` (kept for how it is written) or `idea` (kept for what it says).
 * A work's kind only sets the default role; each highlight is then read on its own, so a philosophical line in a
 * novel can be an idea and a lyrical passage in nature writing can be craft.
 */

export const WORK_KINDS = ['fiction', 'nonfiction', 'poetry', 'hybrid', 'other'] as const;
export type WorkKind = (typeof WORK_KINDS)[number];

export const HIGHLIGHT_ROLES = ['craft', 'idea'] as const;
export type HighlightRole = (typeof HIGHLIGHT_ROLES)[number];
export type RoleSource = 'default' | 'claude' | 'writer';

/** A fixed vocabulary, so grouping the writing they love stays stable instead of drifting into hundreds of one-off tags. */
export const TECHNIQUES = [
  'imagery & description', 'voice & tone', 'dialogue', 'character & interiority', 'structure & device',
  'rhythm & sound', 'setting & atmosphere', 'humour & wit', 'the line that stands alone', 'emotion & restraint',
] as const;
export type Technique = (typeof TECHNIQUES)[number];

/** What a highlight is assumed to be before it is read: fiction and poetry for the writing, nonfiction for the idea, hybrids undecided. */
export function defaultRole(kind: WorkKind | null | undefined): HighlightRole | null {
  if (kind === 'fiction' || kind === 'poetry') return 'craft';
  if (kind === 'nonfiction') return 'idea';
  return null;
}

/**
 * Works whose idea-highlights feed the textbook (what they say is distilled and filed by domain): nonfiction, hybrids, and `other`
 * (reference works, articles, instructions) — those are read for what they say too. Fiction and poetry are not: they are kept for the writing.
 */
export const feedsTextbook = (kind: WorkKind | null | undefined): boolean => kind === 'nonfiction' || kind === 'hybrid' || kind === 'other';
