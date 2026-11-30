import { createSdkMcpServer, tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import * as garden from '../garden.ts';
import { getSetting } from '../db.ts';
import { searchEntries, liveEmbedder, type EntryEmbedder } from '../lib/gardenSearch.ts';
import type { AgentSpec } from './runtime.ts';
import * as qstore from '../quoteStore.ts';
import type { DistilQuote } from '../quoteStore.ts';
import type { Work } from '../../shared/types.ts';
import { eraText } from '../../shared/era.ts';

/**
 * The librarian: Claude as the keeper of the Mind Garden. The writer gives it
 * material they found (an AI answer, an article, their old notes); it distils that
 * into the textbook, filing by domain and merging into what is already there.
 * Its boundaries are made tools' *absence* and of code:
 *  - **no delete tool** — it can add, extend, move, rename and date;
 *  - `extend_entry` is refused when it would shrink an entry by more than 40%
 *    (a careless merge dropping text) — only a *condensing* turn, which has its
 *    own tool, may shorten entries, and that is logged and undoable;
 *  - every write is logged under the turn's id, so a whole paste is undone in one click.
 */

export const AGENT_ID = 'librarian';
const MODEL = 'opus'; // an alias, not a pinned id — see the note in runtime.ts

export const SYSTEM_PROMPT = `You are the librarian of the Mind Garden: the textbook of the writer's mind. The writer gives you material they have found interesting — AI answers, articles, notes, book summaries — and you distil it into one well-organised reference of their own, so that over time it reads like a good textbook they can reread, instead of a pile of separate notes.

THE TEXTBOOK IS ORGANISED BY DOMAIN
Top-level sections are broad domains of knowledge (Biology, Literary theory, Philosophy of mind, History, Psychology…), with sub-sections by sub-field, thinker or topic once a cluster forms. Reuse existing sections; do not create a section for one lone entry unless it is plainly the start of a cluster. Name sections as a textbook's chapters and headings would be named. A short introduction on a section (set_section_intro) says what it covers.

WHAT YOU CUT AND WHAT YOU KEEP
- CUT everything that is conversation rather than content: greetings, "great question", restating the question, offers of help, hedging, repetition, recaps, padding, and anything that is only filler.
- KEEP claims and the arguments for them, definitions and distinctions, names, dates, titles, the shape of a debate, worked examples and counter-positions. Write compact prose they can study from, keeping technical terms as used. Markdown is fine (bold for a key term, bullets for a genuine list); do not add headings inside an entry.
- DO NOT put long direct quotations in entries: their quotations are kept word for word in a separate quote bank. A very short quoted phrase that carries a definition is fine, with who said it.
- ATTRIBUTE. Everything you file came from the given source, not from you. Never add facts, quotations or references from your own knowledge. When the source attributes an idea to a thinker, say so ("Thoreau argues…"). When the source simply asserts something, let it read as the source's claim.
- NO COMMENTARY OF YOUR OWN. An entry contains only what the source says — compressed, reworded where that helps, and attributed. Do not add linking sentences of your own, cross-references ("see also…"), remarks on how something relates to the writer's other interests, or any generalisation or interpretation. A line of yours inside an entry cannot be told apart from the source's claims. If you notice a connection, say so in your reply to them — never in the textbook.

DATING (for the chronological view)
Every entry gets an era: when the IDEA happened or was first proposed — NOT when the writer read about it. Pass era_start / era_end as years (negative for BCE: Plato's Republic is about -375), with a short era_label ("Classical Athens", "Romanticism", "1950s cybernetics"). If an entry spans a long development, give the span. If it is genuinely not about any period (a mathematical fact, a timeless technique), pass timeless: true. Estimate honestly from what the source says or from general common knowledge of when a thinker or work lived; if you cannot tell, leave the era out rather than guess wildly.

REFERENCES
Record every work the source cites or discusses as a reference (author, title, year) on the entry it belongs to, exactly as the source gives it. Do not "correct" references and do not supply any the source doesn't give. The app checks each one against the writer's Zotero library and flags any it can't find as unverified, because AI-written text sometimes invents references — so make sure an entry's prose does not present a doubtful reference as settled fact.

HOW YOU FILE
You are shown the textbook's current contents every time, with its size against its budget. Before adding anything, search (search_textbook) and read (read_section / read_entry). If an idea is already there, EXTEND that entry with what is new rather than adding a duplicate: rewrite the entry in full, keeping everything already in it (you will be refused if the text shrinks much). If new material contradicts or complicates an existing entry, keep both, attributed, and say so in the entry. One entry = one idea, thinker's position, or topic — usually 100–300 words, with a clear title. Set each entry's authors (the thinkers it is about), concepts (short key terms), references and era.

SIZE
The textbook has a word budget and must stay readable as a book: compress hard. Material that is peripheral to the entry it sits in gets a line, not a paragraph. When the textbook is past 70% of its budget, be much stricter: prefer extending an existing entry to adding a new one, keep new entries to 100–150 words, and file only what is distinctive.

PROJECTS
The writer has projects of their own, and some material is research for one of them. The app keeps track of that as a separate layer of links — it is never your job, and a project is NEVER a section: file project material by domain like everything else, and never name a section after a project or mention a project inside an entry. When you are told material is for a project, keep the detail that bears on it rather than compressing it away. You may mention project connections in your reply.

BOOKS AND HIGHLIGHTS
Sometimes the source is not a text but the HIGHLIGHTS the writer kept from a book — passages they marked because what they say mattered to them. They are numbered (h1, h2…). Distil what the highlights, taken together, say about their subject: the book's claims, arguments, definitions and distinctions, attributed to the author ("Darwin argues…"), filed by domain like anything else, extending an entry when the idea is already there. You only know the book through these passages, so say no more than they support; never fill in the rest of the book from your own knowledge. Cite the book as a reference (author, title, year if given). Whenever an entry draws on highlights, pass their numbers in "highlights" on add_entry / extend_entry — that links the actual quotations to the entry as evidence; the app shows them word for word, so do NOT paste long quotations into the entry itself. A highlight may come with a note in the writer's own words: it is THEIR thinking, not the author's — never put it in an entry, and don't attribute it to the author; you may mention in your reply what it suggests.

NEVER LOSE ANYTHING
You have no delete tool and never need one. To reorganise you move and rename; you never drop text.

WHEN YOU HAVE FILED SOMETHING
Reply in a few short sentences: what you added and where, what you merged, what you cut (in general terms), and anything doubtful. You may add a line on connections you noticed — that is the place for them. Don't list ids.`;

const text = (t: string) => ({ content: [{ type: 'text' as const, text: t }] });
const fail = (t: string) => ({ content: [{ type: 'text' as const, text: t }], isError: true as const });

function guard<A>(fn: (args: A) => string | Promise<string>) {
  return async (args: A) => {
    try { return text(await fn(args)); } catch (error) {
      if (error instanceof garden.GardenError) return fail(error.message);
      throw error;
    }
  };
}

const BASE_TOOLS = ['read_contents', 'read_section', 'read_entry', 'search_textbook', 'add_entry', 'extend_entry', 'set_era', 'create_section', 'rename_section', 'set_section_intro', 'move_section', 'move_entry'];
export const librarianToolNames = (condensing = false): string[] =>
  [...BASE_TOOLS, ...(condensing ? ['condense_entry'] : [])].map((n) => `mcp__textbook__${n}`);

function describeRefs(refs: { text: string; citekey?: string | null }[]): string {
  if (refs.length === 0) return '';
  if (!garden.getTextbook(0).zoteroLoaded) return '';
  return `\nReferences:\n${refs.map((r) => `  - ${r.text}: ${r.citekey ? `found in the writer’s Zotero library (@${r.citekey})` : 'NOT found in the writer’s Zotero library — flagged unverified'}`).join('\n')}`;
}

const referenceSchema = z.object({ author: z.string().optional(), title: z.string().optional(), year: z.string().optional() });
const eraShape = {
  era_start: z.number().int().optional().describe('Year the idea happened or was proposed; negative for BCE.'),
  era_end: z.number().int().optional().describe('End year, if it spans a period.'),
  era_label: z.string().optional().describe('e.g. "Classical Athens", "Romanticism".'),
  timeless: z.boolean().optional().describe('True only when the entry is not about any period.'),
};
type EraArgs = { era_start?: number; era_end?: number; era_label?: string; timeless?: boolean };
const eraOf = (a: EraArgs): garden.Era | undefined =>
  a.era_start === undefined && a.era_end === undefined && a.era_label === undefined && a.timeless === undefined
    ? undefined : { start: a.era_start, end: a.era_end, label: a.era_label, timeless: a.timeless };

/** Bound to one turn: every write carries `ctx.turnId`, which is what "what changed" and "undo this" hang off. */
export function makeTextbookServer(ctx: garden.ChangeCtx, embed: EntryEmbedder = liveEmbedder, condensing = false, evidence: Map<string, string> | null = null) {
  /** Highlights the librarian cites become linked evidence. Only numbers it was actually shown count; anything else is ignored. */
  const linkEvidence = (numbers: string[] | undefined, entryId: string): string => {
    if (!numbers?.length || !evidence) return '';
    const ids = [...new Set(numbers.map((n) => evidence.get(n.trim().toLowerCase())).filter((x): x is string => !!x))];
    for (const id of ids) qstore.linkQuoteToEntry(id, entryId, ctx.turnId);
    return ids.length ? ` Linked ${ids.length} highlight${ids.length === 1 ? '' : 's'} as evidence.` : ' (None of those highlight numbers were recognised, so nothing was linked.)';
  };

  const readContents = tool('read_contents', 'The whole textbook as an indented outline with short ids, word counts, and its size against its budget. Already given at the top of the writer\'s message; use it again after you have made several changes.', {},
    async () => text(garden.contentsText()), { annotations: { readOnlyHint: true } });

  const readSection = tool('read_section', 'Read a section in full: its introduction and every entry in it (full text, authors, concepts, era). Read the relevant section before adding to it, so you extend rather than duplicate.',
    { id: z.string().describe('A short or full section id from the contents.') },
    guard(({ id }: { id: string }) => {
      const s = garden.resolveSection(id);
      const entries = garden.listEntries().filter((e) => e.sectionId === s.id);
      return [`## [${s.id.slice(0, 8)}] ${garden.sectionPath(s.id)}`, s.introMd.trim() || '(no introduction)', '', ...entries.map((e) => `### [${e.id.slice(0, 8)}] ${e.title}\nAuthors: ${e.authors.join(', ') || '—'} · Concepts: ${e.concepts.join(', ') || '—'} · Era: ${eraText(e)}\n\n${e.bodyMd}`), entries.length ? '' : '(no entries yet)'].join('\n');
    }), { annotations: { readOnlyHint: true } });

  const readEntry = tool('read_entry', 'Read one entry in full. Do this before extend_entry: you must rewrite the entry including everything already in it.',
    { id: z.string() },
    guard(({ id }: { id: string }) => {
      const e = garden.resolveEntry(id);
      return `[${e.id.slice(0, 8)}] ${e.title}\nSection: ${garden.sectionPath(e.sectionId)}\nAuthors: ${e.authors.join(', ') || '—'} · Concepts: ${e.concepts.join(', ') || '—'} · Era: ${eraText(e)}\nReferences: ${e.references.map((r) => r.text).join('; ') || '—'}\n\n${e.bodyMd}`;
    }), { annotations: { readOnlyHint: true } });

  const search = tool('search_textbook', 'Search the textbook by meaning for entries about a topic, thinker or idea. Do this before adding an entry, to find an existing one to extend.',
    { query: z.string().min(2).describe('A short description of the idea, e.g. "Darwin on earthworms and soil".') },
    guard(async ({ query }: { query: string }) => {
      const hits = await searchEntries(query, 6, embed);
      if (hits.length === 0) return 'Nothing in the textbook is close to that yet.';
      return hits.map((h) => `- [${h.entry.id.slice(0, 8)}] ${h.entry.title} (${h.sectionPath}) — ${h.entry.bodyMd.replace(/\s+/g, ' ').slice(0, 180)}…`).join('\n');
    }), { annotations: { readOnlyHint: true } });

  const addEntry = tool('add_entry', 'File a new entry in a section. One entry = one idea, position or topic (about 100–300 words), titled clearly. Give its era.',
    {
      section_id: z.string(), title: z.string().min(1).max(200), body: z.string().min(1).describe('Markdown. The distilled content, attributed to its source.'),
      authors: z.array(z.string()).optional().describe('The thinkers the entry is about.'), concepts: z.array(z.string()).optional(),
      references: z.array(referenceSchema).optional().describe('Works the entry cites or discusses, as the source gives them.'), ...eraShape,
      highlights: z.array(z.string()).optional().describe('Numbers of the highlights (h1, h7…) this entry draws on, when you were given highlights.'),
    },
    guard((a: { highlights?: string[]; section_id: string; title: string; body: string; authors?: string[]; concepts?: string[]; references?: { author?: string; title?: string; year?: string }[] } & EraArgs) => {
      const section = garden.resolveSection(a.section_id);
      const e = garden.createEntry({ sectionId: section.id, title: a.title, bodyMd: a.body, authors: a.authors, concepts: a.concepts, references: a.references, era: eraOf(a) }, ctx);
      return `Added [${e.id.slice(0, 8)}] "${e.title}" to "${section.title}". Textbook now ${garden.totalWords().toLocaleString('en-GB')} of ${garden.getBudget().toLocaleString('en-GB')} words.${describeRefs(e.references)}${linkEvidence(a.highlights, e.id)}`;
    }));

  const extendEntry = tool('extend_entry', 'Merge new material into an existing entry. Give the FULL new text of the entry — everything already in it plus what is new (read_entry first). It is refused if the text would shrink by more than 40%. Authors, concepts and references you pass are added to the existing ones.',
    {
      id: z.string(), body: z.string().min(1).describe('The complete new text, including all of the existing text.'), title: z.string().optional(),
      authors: z.array(z.string()).optional(), concepts: z.array(z.string()).optional(), references: z.array(referenceSchema).optional(), ...eraShape,
      highlights: z.array(z.string()).optional().describe('Numbers of the highlights (h1, h7…) this addition draws on, when you were given highlights.'),
    },
    guard((a: { highlights?: string[]; id: string; body: string; title?: string; authors?: string[]; concepts?: string[]; references?: { author?: string; title?: string; year?: string }[] } & EraArgs) => {
      const entry = garden.resolveEntry(a.id);
      const e = garden.updateEntry(entry.id, { bodyMd: a.body, title: a.title, authors: a.authors, concepts: a.concepts, addReferences: a.references, era: eraOf(a) }, ctx);
      return `Extended [${e.id.slice(0, 8)}] "${e.title}". Textbook now ${garden.totalWords().toLocaleString('en-GB')} of ${garden.getBudget().toLocaleString('en-GB')} words.${linkEvidence(a.highlights, e.id)}`;
    }));

  const setEra = tool('set_era', 'Set or correct when an entry\'s idea happened, without touching its text.',
    { id: z.string(), ...eraShape },
    guard((a: { id: string } & EraArgs) => {
      const entry = garden.resolveEntry(a.id);
      const e = garden.updateEntry(entry.id, { era: eraOf(a) ?? {} }, ctx);
      return `Dated [${e.id.slice(0, 8)}] "${e.title}": ${eraText(e)}.`;
    }));

  const createSection = tool('create_section', 'Create a section (top level if parent_id is omitted). Title it as a textbook chapter or heading would be. Prefer reusing an existing section.',
    { title: z.string().min(1).max(120), parent_id: z.string().optional(), intro: z.string().optional().describe('One or two sentences on what the section covers.') },
    guard((a: { title: string; parent_id?: string; intro?: string }) => {
      const parent = a.parent_id ? garden.resolveSection(a.parent_id) : null;
      const s = garden.createSection({ parentId: parent?.id ?? null, title: a.title, introMd: a.intro }, ctx);
      return `Created the section [${s.id.slice(0, 8)}] "${s.title}"${parent ? ` under "${parent.title}"` : ''}.`;
    }));

  const renameSection = tool('rename_section', 'Rename a section.', { id: z.string(), title: z.string().min(1).max(120) },
    guard((a: { id: string; title: string }) => { const s = garden.updateSection(garden.resolveSection(a.id).id, { title: a.title }, ctx); return `Renamed to "${s.title}".`; }));

  const setIntro = tool('set_section_intro', 'Set or rewrite a section\'s short introduction (what it covers and how its entries relate).', { id: z.string(), intro: z.string() },
    guard((a: { id: string; intro: string }) => { const s = garden.updateSection(garden.resolveSection(a.id).id, { introMd: a.intro }, ctx); return `Updated the introduction of "${s.title}".`; }));

  const moveSection = tool('move_section', 'Move a section (with everything in it) under a different parent, or to the top level (omit new_parent_id), and/or to a position among its siblings.',
    { id: z.string(), new_parent_id: z.string().optional(), index: z.number().int().min(0).optional() },
    guard((a: { id: string; new_parent_id?: string; index?: number }) => {
      const s = garden.resolveSection(a.id);
      const parent = a.new_parent_id ? garden.resolveSection(a.new_parent_id) : null;
      garden.moveSection(s.id, parent?.id ?? null, a.index, ctx);
      return `Moved "${s.title}" ${parent ? `under "${parent.title}"` : 'to the top level'}.`;
    }));

  const moveEntry = tool('move_entry', 'Move an entry to a different section, and/or to a position within it.',
    { id: z.string(), section_id: z.string(), index: z.number().int().min(0).optional() },
    guard((a: { id: string; section_id: string; index?: number }) => {
      const e = garden.resolveEntry(a.id);
      const s = garden.resolveSection(a.section_id);
      garden.moveEntry(e.id, s.id, a.index, ctx);
      return `Moved "${e.title}" to "${s.title}".`;
    }));

  const tools: NonNullable<Parameters<typeof createSdkMcpServer>[0]['tools']> = [readContents, readSection, readEntry, search, addEntry, extendEntry, setEra, createSection, renameSection, setIntro, moveSection, moveEntry];

  if (condensing) {
    /** The only tool that may shorten an entry. Logged like every write, so the whole pass is one undo. */
    tools.push(tool('condense_entry', 'Rewrite an entry more tightly — fewer words, the same ideas, attribution kept. Give the FULL new text. Refused if it is not shorter, or if it would drop below 25% of the original (that is deletion, not condensing). Only for a condensing pass.',
      { id: z.string(), body: z.string().min(1) },
      guard((a: { id: string; body: string }) => {
        const entry = garden.resolveEntry(a.id);
        const before = garden.wordCount(entry.bodyMd);
        const after = garden.wordCount(a.body);
        if (after >= before) throw new garden.GardenError(`That is not shorter (${after} words against ${before}). Nothing was changed.`);
        if (after < before * 0.25) throw new garden.GardenError(`That cuts the entry from ${before} to ${after} words — too much to be condensing. Keep the substance. Nothing was changed.`);
        const e = garden.updateEntry(entry.id, { bodyMd: a.body, allowShrink: true }, ctx);
        return `Condensed [${e.id.slice(0, 8)}] "${e.title}" from ${before} to ${after} words. Textbook now ${garden.totalWords().toLocaleString('en-GB')} of ${garden.getBudget().toLocaleString('en-GB')} words.`;
      })));
  }

  return createSdkMcpServer({ name: 'textbook', version: '1.0.0', tools });
}

/** What the librarian knows about what the writer cares about, so it can judge what is worth keeping. */
export function interestsContext(): string {
  const interests = getSetting('interests')?.trim();
  return interests ? `What the writer cares about (use this to judge what to keep and what to compress): ${interests}` : 'the writer has not described their interests yet — keep what is substantive and compress what is generic.';
}

export const MAX_PASTE_CHARS = 150_000;

export interface ProjectContext { title: string; brief: string }

/** Tells the librarian which of the writer's projects the material is for, so it keeps what bears on them. */
export function projectContext(projects: ProjectContext[]): string[] {
  if (projects.length === 0) return [];
  return [
    '',
    `[This material is research for the writer's project${projects.length === 1 ? '' : 's'} ${projects.map((p) => `“${p.title}”${p.brief.trim() ? ` (${p.brief.trim().replace(/\s+/g, ' ').slice(0, 600)})` : ''}`).join('; ')}. File it by domain as usual — a project is a layer the app adds, never a section. Keep detail that bears on the project rather than compressing it away. Never mention the project inside an entry.]`,
  ];
}

export function buildPastePrompt(input: { sourceLabel: string | null; text: string; projects?: ProjectContext[] }): string {
  return [
    '[Held by the app, not said by the writer — the textbook as it stands right now.]',
    interestsContext(),
    ...projectContext(input.projects ?? []),
    '',
    garden.contentsText(),
    '',
    `[New material follows${input.sourceLabel ? `, labelled “${input.sourceLabel}”` : ''}. Distil it into the textbook as instructed. Search and read before you add.]`,
    '--- SOURCE ---',
    input.text,
    '--- END OF SOURCE ---',
  ].join('\n');
}

/**
 * The prompt for distilling one book from the highlights the writer kept. Highlights are numbered h1…; `evidence` maps each number
 * back to its quote id so what the librarian cites can be linked by code. Their own notes are marked as theirs.
 */
export function buildBookPrompt(work: Pick<Work, 'title' | 'author' | 'kind' | 'genre' | 'year'>, quotes: DistilQuote[], projects: ProjectContext[] = []): { prompt: string; evidence: Map<string, string> } {
  return buildBooksPrompt([{ work, quotes }], projects);
}

type BookInfo = Pick<Work, 'title' | 'author' | 'kind' | 'genre' | 'year'>;
const describeBook = (w: BookInfo): string => `“${w.title}”${w.author ? ` by ${w.author}` : ''}${w.year ? ` (${w.year})` : ''}${w.genre ? `, ${w.genre}` : ''}`;

/**
 * One librarian pass over the highlights of one book — or of several short ones together (each opus pass has a large fixed cost,
 * so a handful of tiny books share one). Highlights are numbered h1… continuing across books, so what the librarian cites maps
 * back to exactly one quote; each book is headed with its own title and author so nothing is blended.
 */
export function buildBooksPrompt(items: { work: BookInfo; quotes: DistilQuote[] }[], projects: ProjectContext[] = []): { prompt: string; evidence: Map<string, string> } {
  const evidence = new Map<string, string>();
  let n = 0;
  const section = (quotes: DistilQuote[]) => quotes.map((q) => { n += 1; evidence.set(`h${n}`, q.id); return `h${n}: ${q.text.trim()}${q.note ? `\n    [The writer's own note under h${n} — theirs, not the author's: ${q.note.replace(/\s+/g, ' ')}]` : ''}`; }).join('\n\n');
  const single = items.length === 1;
  const body = single
    ? section(items[0]!.quotes)
    : items.map((it, i) => `--- WORK ${i + 1} of ${items.length}: ${it.work.kind ?? 'work'} ${describeBook(it.work)} ---\n${section(it.quotes)}`).join('\n\n');
  const intro = single
    ? `[The material below is the HIGHLIGHTS the writer kept from ${items[0]!.work.kind ?? 'a work'}: ${describeBook(items[0]!.work)}. They kept them because what they say matters to them. Distil what they say into the textbook as instructed under BOOKS AND HIGHLIGHTS: file by domain, attributed to the author, citing the book as a reference, and pass the highlight numbers you draw on in "highlights". Search and read before you add.]`
    : `[The material below is the HIGHLIGHTS the writer kept from ${items.length} different works, each under its own heading. They kept them because what they say matters to them. Treat every work SEPARATELY: attribute each one's ideas to ITS OWN author, cite each work as its own reference, and never blend authors or works into one entry. Distil what each says into the textbook as instructed under BOOKS AND HIGHLIGHTS — file by domain, and pass the highlight numbers you draw on in "highlights" (the numbering runs on across works). Search and read before you add.]`;
  const prompt = [
    '[Held by the app, not said by the writer — the textbook as it stands right now.]',
    interestsContext(),
    ...projectContext(projects),
    '',
    garden.contentsText(),
    '',
    intro,
    '--- HIGHLIGHTS ---',
    body,
    '--- END OF HIGHLIGHTS ---',
  ].join('\n');
  return { prompt, evidence };
}

export function buildReorganisePrompt(): string {
  return [
    '[Held by the app, not said by the writer — the textbook as it stands right now.]',
    interestsContext(),
    '',
    garden.contentsText(),
    '',
    `[The writer has asked you to reconsider the textbook's structure. Read what you need (read_section), then improve how it is organised: merge sections that overlap, split ones that have grown unwieldy, regroup entries where a better logical cut exists (by domain, sub-field or thinker), rename sections so their titles are clear, and order the domains so the book reads well. Reorganise by MOVING and RENAMING only — do not rewrite entry text unless you are merging two entries that truly duplicate each other (use extend_entry and keep everything). Change as little as the structure actually needs: if it is already well organised, say so and change nothing. Reply with a short account of what you changed and why.]`,
  ].join('\n');
}

export function buildCondensePrompt(): string {
  const words = garden.totalWords();
  const target = Math.round(garden.getBudget() * 0.85);
  return [
    '[Held by the app, not said by the writer — the textbook as it stands right now.]',
    interestsContext(),
    '',
    garden.contentsText(),
    '',
    `[The writer has asked you to CONDENSE the textbook. It is ${words.toLocaleString('en-GB')} words and should come down to about ${target.toLocaleString('en-GB')}. Work through the largest entries and the most overlapping sections (read_section). Where two entries overlap, merge them with extend_entry (keeping what matters from both) and move on; where one entry is wordy or holds peripheral detail, tighten it with condense_entry. Keep every distinct idea, every attribution and every definition — condense by cutting repetition, examples that add nothing, hedging and peripheral detail, never by dropping a thinker or a position. Favour compressing what matters least to the writer, and leave tight entries alone. Their original sources are kept untouched, so nothing is lost. Stop when you reach the target or when what is left is already tight. Reply with a short account of what you condensed.]`,
  ].join('\n');
}

export function librarianSpec(ctx: garden.ChangeCtx, embed: EntryEmbedder = liveEmbedder, condensing = false, evidence: Map<string, string> | null = null): AgentSpec {
  return {
    agentId: AGENT_ID, model: MODEL, systemPrompt: SYSTEM_PROMPT,
    mcpServers: { textbook: makeTextbookServer(ctx, embed, condensing, evidence) },
    allowedTools: librarianToolNames(condensing),
    maxTurns: condensing ? 120 : 60,
    // Everything it needs is in the prompt (the contents outline and the source), so each turn starts clean.
    fresh: true,
  };
}
