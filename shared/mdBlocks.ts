/**
 * A deliberately small markdown reader for uploaded notes: headings,
 * paragraphs, bulleted/numbered lists, quotations and emphasis — the subset
 * the importers produce (see server/lib/docIngest.ts). Every block records
 * where it sits in the source text (`start`/`end`), which is what lets a
 * search result be highlighted in the reader: the server gives an excerpt's
 * character range, and the block containing it lights up.
 *
 * Pure (no React) so it can be tested; components/Markdown.tsx renders it.
 */

export type MdBlock =
  | { kind: 'heading'; level: number; text: string; start: number; end: number }
  | { kind: 'paragraph'; text: string; start: number; end: number }
  | { kind: 'quote'; text: string; start: number; end: number }
  | { kind: 'list'; ordered: boolean; items: { depth: number; text: string }[]; start: number; end: number };

const LIST_LINE = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;
const HEADING_LINE = /^(#{1,6})\s+(.+?)\s*#*\s*$/;

type LineKind = 'heading' | 'quote' | 'list' | 'text';
const kindOf = (line: string): LineKind => (HEADING_LINE.test(line) ? 'heading' : line.startsWith('>') ? 'quote' : LIST_LINE.test(line) ? 'list' : 'text');

/**
 * Blocks are separated by blank lines — but a chunk of text cut from the middle of a document (or
 * written by hand) often has a heading, a list or a quotation sitting directly against a paragraph with
 * no blank line between. So each blank-line-separated stretch is split further by line type: a heading
 * line is its own block, consecutive list lines are one list, consecutive `>` lines one quotation, and
 * the rest a paragraph. Offsets stay exact.
 */
export function parseBlocks(text: string): MdBlock[] {
  const blocks: MdBlock[] = [];
  const re = /\S[\s\S]*?(?=\n{2,}|$)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    const raw = m[0];
    const base = m.index;
    // Lines with their offsets inside `text`.
    const lines: { text: string; start: number }[] = [];
    let at = 0;
    for (const l of raw.split('\n')) { lines.push({ text: l, start: base + at }); at += l.length + 1; }

    let i = 0;
    while (i < lines.length) {
      const kind = kindOf(lines[i]!.text);
      let j = i + 1;
      if (kind !== 'heading') while (j < lines.length && kindOf(lines[j]!.text) === kind) j += 1;
      const group = lines.slice(i, j);
      const start = group[0]!.start;
      const end = group[group.length - 1]!.start + group[group.length - 1]!.text.length;
      if (kind === 'heading') {
        const h = HEADING_LINE.exec(group[0]!.text)!;
        blocks.push({ kind: 'heading', level: h[1]!.length, text: h[2]!, start, end });
      } else if (kind === 'quote') {
        blocks.push({ kind: 'quote', text: group.map((l) => l.text.replace(/^>\s?/, '')).join('\n'), start, end });
      } else if (kind === 'list') {
        const items = group.map((l) => { const x = LIST_LINE.exec(l.text)!; return { depth: Math.floor(x[1]!.length / 2), text: x[3]! }; });
        blocks.push({ kind: 'list', ordered: /^\s*\d/.test(group[0]!.text), items, start, end });
      } else {
        blocks.push({ kind: 'paragraph', text: group.map((l) => l.text).join('\n'), start, end });
      }
      i = j;
    }
  }
  return blocks;
}

export interface InlineRun { text: string; italic: boolean; bold: boolean; code?: boolean }

const isAlnum = (c: string | undefined): boolean => c !== undefined && /[\p{L}\p{N}]/u.test(c);

/**
 * `*italic*`, `**bold**`, `***both***`, `_italic_`, `__bold__`, `` `code` `` and `[text](link)` → runs, so none
 * of the markers show as stray characters. A backslash escapes the next marker (`\*`). A marker toggles its
 * style; one that never closes was a literal character after all. An underscore inside a word (snake_case)
 * is never emphasis.
 */
export function inlineRuns(text: string): InlineRun[] {
  const runs: InlineRun[] = [];
  let italic = false;
  let bold = false;
  let buf = '';
  const flush = () => { if (buf) { runs.push({ text: buf, italic, bold }); buf = ''; } };
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]!;

    if (ch === '\\' && i + 1 < text.length && /[\\`*_{}\[\]()#+\-.!>~|]/.test(text[i + 1]!)) { buf += text[i + 1]; i += 1; continue; }

    if (ch === '`') {
      const end = text.indexOf('`', i + 1);
      if (end > i + 1) { flush(); runs.push({ text: text.slice(i + 1, end), italic, bold, code: true }); i = end; continue; }
    }

    if (ch === '[') {
      const link = /^\[([^\]]+)\]\(([^)\s]*)[^)]*\)/.exec(text.slice(i));
      if (link) { buf += link[1]; i += link[0].length - 1; continue; }
    }

    if (ch === '*' || ch === '_') {
      let n = 1;
      while (text[i + n] === ch) n += 1;
      const next = text[i + n];
      const prev = text[i - 1];
      const closing = ((n === 1 && italic) || (n === 2 && bold) || (n >= 3 && italic && bold)) && (ch === '*' || !isAlnum(next));
      const opens = next !== undefined && !/\s/.test(next) && (ch === '*' || !isAlnum(prev));
      if (closing || opens) {
        flush();
        if (n >= 3) { italic = !italic; bold = !bold; } else if (n === 2) bold = !bold; else italic = !italic;
        i += n - 1;
        continue;
      }
    }
    buf += ch;
  }
  flush();
  // A marker that never closed was a literal character after all: re-read without emphasis so nothing is silently italicised to the end.
  if (italic || bold) return [{ text, italic: false, bold: false }];
  return runs;
}

/**
 * Markdown as plain text — for one-line previews and anything that truncates text, where cutting
 * in the middle of an emphasis marker would leave a stray `*`. Headings, bullets, quote marks and
 * emphasis are dropped; line breaks become spaces.
 */
export function plainText(md: string): string {
  return md
    .split('\n')
    .map((l) => l.replace(/^\s*(#{1,6}\s+|>\s?|[-*+]\s+|\d+[.)]\s+)/, ''))
    .map((l) => inlineRuns(l).map((r) => r.text).join(''))
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Whether the block overlaps any of the [start, end) ranges. */
export function overlaps(block: { start: number; end: number }, ranges: { start: number; end: number }[]): boolean {
  return ranges.some((r) => r.start < block.end && r.end > block.start);
}
