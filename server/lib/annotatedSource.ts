import { z } from 'zod';
import type { AiClient } from '../agents/oneshot.ts';
import type { QuoteCandidate } from '../../shared/types.ts';
import type { ReadwiseBook } from './readwise.ts';
import { looksLikeReadwise } from './readwise.ts';

/**
 * "Source material" files: a Readwise export that the writer then worked in by hand. Under `## Highlights` the book's own
 * paragraphs are the highlights; their comments are written below them as `> blockquote` lines (not Readwise's `- Note:`
 * lines); and, mixed in, they pasted chatbot output — outlines, "Type A vs Type B" explainers, "Connections to your
 * field" — as headings, bullet lists, ✅ paragraphs, sometimes inside a `>` block.
 *
 * Only the first two are kept: the book's words → the quote bank, their comments → notes under the highlight (so they go to
 * the margin). Pasted chatbot text is neither the author's nor theirs and is left out. (The file itself is still kept word
 * for word as a source; nothing is deleted.)
 *
 * Structure is read by code. The one judgement code cannot make — is this plain paragraph the book's prose, or an AI
 * explanation of the book? — is put to Claude by number, and anything not confirmed as the book's own words is left out
 * (losing a highlight is cheaper than filing a chatbot's sentence as a quotation). Quotes are exact slices of the file.
 */

export type BlockKind = 'text' | 'note' | 'structure';
export interface Block { kind: BlockKind; start: number; end: number; text: string; why?: string }

export function looksLikeAnnotated(text: string): boolean {
  if (!looksLikeReadwise(text) || /^[ \t]*- (?:Note|Tags?):/m.test(text)) return false; // Readwise's own note/colour lines: parseReadwise handles those
  const body = text.slice(text.search(/^## Highlights/m));
  // the writer's `>` comments, or headings/bullets pasted in among the highlights (Walden has no highlights at all, only pasted outline).
  return /^[ \t]*>/m.test(body) || /^#{2,6}[ \t](?!references)/im.test(body.replace(/^## Highlights/m, '')) || /^[-*][ \t]/m.test(body);
}

const stripLinks = (s: string) => s.replace(/\[\[([^\]|]+)(?:\|[^\]]+)?\]\]/g, '$1').replace(/;\s*$/, '').trim();
const LABEL = /^\[\[[^\]]+\]\][ \t]*:[ \t]*/; // "[[fun fact]]: " — the writer's label in front of a highlight, not the author's words
const AI_LEAD = /^(?:[✅✔✓☑🔷🌱🔹🔸📌💡⭐❌➡️▶]|\*\*[^*\n]{2,80}:\*\*)/u; // chatbot-style lead
const isHeading = (s: string) => /^#{1,6}[ \t]/.test(s);
const isRule = (s: string) => /^(?:-{3,}|\*{3,}|_{3,})$/.test(s);
const isList = (s: string) => /^(?:[-*+][ \t]|\d+\.[ \t])/.test(s);

/** Splits the highlights section into blocks, each with its exact range in `raw`. */
export function splitBlocks(raw: string): { title: string; author: string | null; category: string | null; blocks: Block[] } {
  const text = raw.replace(/\r\n?/g, '\n');
  const meta = (key: string): string | null => { const m = new RegExp(`^- ${key}:\\s*(.+)$`, 'mi').exec(text); return m ? stripLinks(m[1]!) : null; };
  const h1 = text.split('\n').find((l) => /^# /.test(l));
  const title = meta('Full Title') ?? (h1 ? h1.replace(/^# /, '').trim() : 'Untitled');
  const author = meta('Author');
  const category = meta('Category')?.replace(/^#/, '') ?? null;
  const header = /^## Highlights[ \t]*\n?/m.exec(text);
  if (!header) return { title, author, category, blocks: [] };
  const bodyStart = header.index + header[0].length;
  const rest = text.slice(bodyStart);
  // A later "## " section, or the references list, ends the highlights. (The "# Title -- Author" line is a one-# heading and is skipped.)
  const stop = rest.search(/^(?:## |### references)/m);
  const body = stop === -1 ? rest : rest.slice(0, stop);

  const blocks: Block[] = [];
  const re = /\S[^\n]*(?:\n(?![ \t]*\n)[^\n]*)*/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(body))) {
    const at = bodyStart + m.index;
    const lines = m[0].split('\n');
    const offsets: number[] = []; let o = at;
    for (const l of lines) { offsets.push(o); o += l.length + 1; }
    // A block can hold a highlight with its comment on the next line, no blank between.
    const firstNote = lines.findIndex((l) => /^[ \t]*>/.test(l));
    const cut = firstNote === -1 ? lines.length : firstNote;
    if (cut > 0) pushBlock(blocks, lines.slice(0, cut), offsets.slice(0, cut), raw);
    if (firstNote !== -1) pushNote(blocks, lines.slice(firstNote), offsets.slice(firstNote));
  }
  return { title, author, category, blocks };
}

function pushBlock(out: Block[], lines: string[], offsets: number[], _raw: string): void {
  const first = lines[0]!;
  const lead = first.trim();
  const start = offsets[0]! + (first.length - first.trimStart().length);
  const lastIdx = lines.length - 1;
  const end = offsets[lastIdx]! + lines[lastIdx]!.trimEnd().length;
  const text = lines.map((l, i) => (i === 0 ? l.trimStart() : l)).join('\n').trimEnd();
  if (isHeading(lead)) return void out.push({ kind: 'structure', start, end, text, why: 'heading' });
  if (isRule(lead)) return void out.push({ kind: 'structure', start, end, text, why: 'rule' });
  if (/^!\[/.test(lead)) return void out.push({ kind: 'structure', start, end, text, why: 'image' });
  if (isList(lead)) {
    // A list straight after a comment is the comment running on (The writer pasted a definition); the pasted-text check below judges it.
    const prev = out[out.length - 1];
    if (prev?.kind === 'note') { prev.end = end; prev.text += `\n\n${text}`; return; }
    return void out.push({ kind: 'structure', start, end, text, why: 'list' });
  }
  if (AI_LEAD.test(lead)) return void out.push({ kind: 'structure', start, end, text, why: 'chatbot-style lead' });
  if (text.replace(LABEL, '').length < 12) return void out.push({ kind: 'structure', start, end, text, why: 'fragment' });
  out.push({ kind: 'text', start, end, text });
}

function pushNote(out: Block[], lines: string[], offsets: number[]): void {
  const first = lines[0]!;
  const start = offsets[0]! + /^[ \t]*>[ \t]*/.exec(first)![0].length; // the words after the ">"
  const last = lines.length - 1;
  const end = offsets[last]! + lines[last]!.trimEnd().length;
  const text = lines.map((l) => l.replace(/^[ \t]*>[ \t]?/, '').trim()).join('\n').replace(/`+$/, '').trim();
  if (!text) return;
  out.push({ kind: 'note', start, end, text });
}

/* ---------------- the one judgement: the book's words, or pasted chatbot text? ---------------- */

const SYSTEM = `You help the writer clean up reading notes. A file holds numbered pieces from one book's notes. Plain paragraphs (c1, c2…) are one of three things: (a) the book's OWN prose that the writer highlighted; (b) the writer's own thoughts, written without a ">" (informal, first person, reactions, questions, ideas, often with [[tags]] such as "[[question]]: …"); or (c) text a chatbot wrote ABOUT the book or its ideas that they pasted in (summaries, outlines, "key idea" explainers, definitions, comparisons, "connections to your field", second-person advice, bullet-style or listicle prose). Comments (n1, n2…) are either (a) the writer's own thoughts, reactions, questions and ideas, or (b) pasted explanatory text a chatbot or reference source wrote (definitions, neat expository explainers, text with markdown bold headings or "Here's a clear breakdown"). The writer's own comments are personal, informal, often first person, and may carry [[tags]]. Judge by voice and role: a published author writing in the book's own voice is (a); an even, expository, explanatory voice addressed to a reader of the notes is (b). Reply with ONLY JSON: {"bookWords":["c1",…],"writersComments":["n1","c4",…]} — bookWords lists only the plain paragraphs that are the book's own prose; writersComments lists every piece (comment or plain paragraph) that is the writer's own thought. Leave out chatbot/pasted text. When unsure, leave a piece out.`;

const schema = z.object({ bookWords: z.array(z.string()), writersComments: z.array(z.string()) });
const WINDOW = 36;

export interface AnnotatedReport { quotes: number; notes: number; leftOut: { structure: number; pasted: number; commentsPasted: number; orphanNotes: number } }
export interface AnnotatedBook extends ReadwiseBook { report: AnnotatedReport; orphanNotes: { text: string; start: number; end: number }[] }

/** Pieces in order, as sent: each window shows the neighbours' kind so Claude can see a comment follows a highlight. */
export async function parseAnnotated(raw: string, ai: AiClient, fallbackTitle = 'Untitled'): Promise<AnnotatedBook> {
  const { title, author, category, blocks } = splitBlocks(raw);
  const cand = blocks.map((b, i) => ({ b, i })).filter((x) => x.b.kind === 'text' || x.b.kind === 'note');
  const quoteAt = new Set<number>(); const writerAt = new Set<number>();
  for (let w = 0; w < cand.length; w += WINDOW) {
    const win = cand.slice(w, w + WINDOW);
    let c = 0; let n = 0;
    const ids = new Map<string, number>();
    const shown = win.map((x) => {
      const id = x.b.kind === 'text' ? `c${++c}` : `n${++n}`;
      ids.set(id, x.i);
      const prev = blocks[x.i - 1]; const next = blocks[x.i + 1];
      const around = `${prev ? `after ${prev.kind === 'structure' ? prev.why : prev.kind}` : 'first'}, ${next ? `before ${next.kind === 'structure' ? next.why : next.kind}` : 'last'}`;
      return `${id} [${around}]: ${x.b.text.replace(/\s+/g, ' ').slice(0, 420)}`;
    }).join('\n');
    const ans = await ai.json(`Book: “${title}”${author ? ` by ${author}` : ''}\n\nPieces:\n${shown}\n\nReply with ONLY the JSON.`, schema, { model: 'sonnet', system: SYSTEM });
    for (const id of ans.bookWords) { const at = ids.get(id); if (at !== undefined && blocks[at]!.kind === 'text') quoteAt.add(at); } // invented ids ignored
    for (const id of ans.writersComments) { const at = ids.get(id); if (at !== undefined && !quoteAt.has(at)) writerAt.add(at); }
  }
  return assemble(raw, { title: title === 'Untitled' ? fallbackTitle : title, author, category }, blocks, quoteAt, writerAt);
}

/** Builds quotes from the blocks Claude confirmed; a comment hangs under the nearest kept highlight above it. */
export function assemble(raw: string, head: { title: string; author: string | null; category: string | null }, blocks: Block[], quoteAt: Set<number>, writerAt: Set<number>): AnnotatedBook {
  const quotes: QuoteCandidate[] = [];
  const report: AnnotatedReport = { quotes: 0, notes: 0, leftOut: { structure: 0, pasted: 0, commentsPasted: 0, orphanNotes: 0 } };
  const orphanNotes: AnnotatedBook['orphanNotes'] = [];
  let current: QuoteCandidate | null = null; // the highlight a comment would hang under: the previous block, if it was kept
  blocks.forEach((b, i) => {
    if (b.kind === 'structure') { report.leftOut.structure += 1; current = null; return; }
    if (b.kind === 'text' && quoteAt.has(i)) {
      const t = b.text.replace(LABEL, '').trim();
      const q: QuoteCandidate = { text: t, author: head.author, work: head.title, locator: null, category: head.category };
      quotes.push(q); current = q; return;
    }
    if (!writerAt.has(i)) { // pasted chatbot text, as a plain paragraph or inside a ">" comment
      if (b.kind === 'text') { report.leftOut.pasted += 1; current = null; } else report.leftOut.commentsPasted += 1;
      return;
    }
    if (!current) { orphanNotes.push({ text: b.text, start: b.start, end: b.end }); report.leftOut.orphanNotes += 1; return; }
    if (current.note) { current.note = { text: `${current.note.text}\n\n${b.text}`, start: current.note.start, end: b.end }; } // a second comment under the same highlight
    else current.note = { text: b.text, start: b.start, end: b.end };
  });
  report.quotes = quotes.length; report.notes = quotes.filter((q) => q.note).length;
  void raw;
  return { title: head.title, author: head.author, category: head.category, quotes, report, orphanNotes };
}
