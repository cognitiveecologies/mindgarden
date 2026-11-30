import { z } from 'zod';
import type { AiClient } from '../agents/oneshot.ts';
import type { Unit } from '../margins.ts';
import { unitKey } from '../margins.ts';
import { chunkMarkdown } from './chunking.ts';

/**
 * Notes that are theirs but have chatbot text pasted into them. A writer's thinking-in-progress notes
 * are all *their* ideas, but they worked them out in conversation with a chatbot and pasted its replies in
 * beside their own words. Only their words go to the margin: the replies are neither theirs nor anyone's considered writing,
 * and an AI's elaboration of their idea is not their idea. (The file is still kept whole, word for word, as a source.)
 *
 * Code finds the pieces and their exact character ranges; Claude only says, by number, which pieces are theirs; anything
 * not confirmed as theirs is left out. A note with no sign of pasted text is not sent to Claude at all.
 */

export type PieceKind = 'text' | 'structure';
export interface Piece { kind: PieceKind; start: number; end: number; text: string }

const EMOJI = /[\u{1F300}-\u{1FAFF}✅✨⭐➡▶]/u;
const isHeading = (s: string) => /^#{1,6}[ \t]/.test(s);
const isRule = (s: string) => /^(?:-{3,}|\*{3,}|_{3,})$/.test(s);
const isList = (s: string) => /^(?:[-*+][ \t]|\d+\.[ \t])/.test(s);
const isTable = (s: string) => /^\|.*\|$/.test(s);
const META = /^(?:\d{4}-\d{2}-\d{2}|\d{1,2}:\d{2}|Status:.*|Tags:.*)$/;

/** True when a note carries chatbot-style text, so it is worth asking whose each piece is. Deliberately a cheap, loose test. */
export function hasPastedText(text: string): boolean {
  let score = 0;
  if (/^\|[\s:|-]{3,}\|$/m.test(text)) score += 2; // a markdown table
  if (/^#{2,4}[ \t]*(?:[\u{1F300}-\u{1FAFF}]|\*\*)/mu.test(text)) score += 2; // emoji or bold in a heading
  if (/\b(?:Would you like|Let me know if|If you['’]d like|I can help|Just say the word|Absolutely\s*[—-]|Yes\s*—)/i.test(text)) score += 2;
  if (/\b(?:your thesis|your theory|your work|your phrase|your essay|you might|you could)\b/i.test(text)) score += 1;
  if (/[^\s>]\n>[ \t]*\S/.test(text)) score += 2; // a passage with its source in a ">" line right under it ("> The Natural History of Selborne -- Gilbert White"): someone else's words
  if ((text.match(EMOJI) ?? []).length >= 3) score += 1;
  if ((text.match(/\*\*[^*\n]{3,}\*\*/g) ?? []).length >= 6) score += 1;
  return score >= 2;
}

/**
 * Pieces in order with exact offsets: paragraphs split on blank lines; a list followed straight by a plain line splits
 * there (a bullet list with their one-line verdict under it is two pieces). The note's head (date, time, Status, Tags), the
 * `# title`, other headings, rules, tables and `### references` are `structure` and never go to Claude or the margin.
 */
export function splitPieces(text: string): Piece[] {
  const out: Piece[] = [];
  let lines: string[] = []; let starts: number[] = [];
  const flush = () => {
    if (!lines.length) return;
    const start = starts[0]!; const end = starts[starts.length - 1]! + lines[lines.length - 1]!.length;
    const body = lines.join('\n').trim();
    const first = lines[0]!.trim();
    let kind: PieceKind = 'text';
    if (lines.every((l) => META.test(l.trim()) || !l.trim())) kind = 'structure';
    else if (isHeading(first) && lines.length === 1) kind = 'structure';
    else if (isRule(first) && lines.length === 1) kind = 'structure';
    else if (lines.every((l) => isTable(l.trim()))) kind = 'structure';
    else if (body.length < 12) kind = 'structure';
    out.push({ kind, start, end, text: text.slice(start, end) });
    lines = []; starts = [];
  };
  let pos = 0; let inList = false;
  for (const line of text.split('\n')) {
    const t = line.trim();
    if (!t) { flush(); inList = false; }
    else {
      const li = isList(t); const indented = /^\s/.test(line);
      if (lines.length && inList && !li && !indented) flush(); // plain line right after a list
      if (isHeading(t) && lines.length) flush();
      lines.push(line); starts.push(pos);
      inList = li || (inList && indented);
      if (isHeading(t)) flush();
    }
    pos += line.length + 1;
  }
  flush();
  return out;
}

const SYSTEM = `You help a writer separate their own writing from chatbot text in their thinking notes. The notes are about the writer's own ideas, which they worked out in conversation with a chatbot, pasting its replies in beside their own words. Numbered pieces are in file order. A piece is THE WRITER'S if they wrote it: informal, first person, fragmentary notes, brainstorm lists, questions and prompts they typed to the chatbot ("Could … be seen as …?", "How could I bring in … Can you suggest another way to put this?"), plans, one-line verdicts (for example "For the essay: …"), lists of terms or keywords they are collecting, and typos. A piece is NOT theirs if it is the chatbot's reply or document: polished expository prose, "Yes—" or "Absolutely—" openings, emoji headings, bold headings and bold key terms throughout, bullet breakdowns, definitions, "Mapped Example / Vocabulary Family" entries, tables, "Sample integration" paragraphs, sentences that address the writer as "you/your theory", offers ("Would you like…"), invented slogans and author statements it drafted, or suggested citation-ready paragraphs. A piece is also NOT theirs if it is quoted from a book or article (often a ">" line with an attributed [[source]]). Judge by voice and role, not topic: the chatbot discusses the writer's ideas, but that does not make its words theirs. Reply with ONLY JSON: {"hers":["p1","p4",…]}. When unsure, leave a piece out.`;
const schema = z.object({ hers: z.array(z.string()) });
const WINDOW = 30;

export interface OwnVoice { units: Unit[]; hers: number; left: number }

/** Which pieces of a note are theirs, by Claude's numbers. Only text pieces are ever offered; invented ids are ignored. */
export async function herPieces(title: string, pieces: Piece[], ai: AiClient): Promise<Set<number>> {
  const cand = pieces.map((p, i) => ({ p, i })).filter((x) => x.p.kind === 'text');
  const hers = new Set<number>();
  for (let w = 0; w < cand.length; w += WINDOW) {
    const win = cand.slice(w, w + WINDOW);
    const ids = new Map<string, number>();
    const shown = win.map((x, n) => { const id = `p${n + 1}`; ids.set(id, x.i); return `${id}: ${x.p.text.replace(/\s+/g, ' ').slice(0, 480)}`; }).join('\n');
    const ans = await ai.json(`Note: “${title}”\n\nPieces:\n${shown}\n\nReply with ONLY the JSON.`, schema, { model: 'sonnet', system: SYSTEM });
    for (const id of ans.hers) { const at = ids.get(id); if (at !== undefined) hers.add(at); }
  }
  return hers;
}

/**
 * The units of a note that are theirs, as exact ranges of the source (pieces that sit side by side are joined, then cut to
 * paragraph groups like any of their writing). `null` when the note shows no pasted text — the caller places it whole.
 */
export async function ownUnits(sourceId: string, title: string, text: string, ai: AiClient, minChars: number): Promise<OwnVoice | null> {
  if (!hasPastedText(text)) return null;
  const pieces = splitPieces(text);
  const hers = await herPieces(title, pieces, ai);
  return unitsFromPieces(sourceId, text, pieces, hers, minChars);
}

export function unitsFromPieces(sourceId: string, text: string, pieces: Piece[], hers: Set<number>, minChars: number): OwnVoice {
  const units: Unit[] = [];
  let i = 0;
  while (i < pieces.length) {
    if (!hers.has(i)) { i += 1; continue; }
    let j = i;
    while (j + 1 < pieces.length && hers.has(j + 1)) j += 1; // a run of their pieces (nothing of anyone else's between them)
    const from = pieces[i]!.start; const to = pieces[j]!.end;
    for (const c of chunkMarkdown(text.slice(from, to), 500, 1100)) {
      const start = from + c.charStart; const end = from + c.charEnd;
      const t = text.slice(start, end);
      if (t.trim().length < minChars) continue;
      units.push({ key: unitKey(sourceId, start, t), start, end, text: t });
    }
    i = j + 1;
  }
  const kept = pieces.filter((_p, k) => hers.has(k)).length;
  return { units, hers: kept, left: pieces.filter((p) => p.kind === 'text').length - kept };
}
