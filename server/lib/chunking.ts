/**
 * Splits a markdown document into passages for search: heading-aware, about
 * 1,200 characters each, cut at paragraph boundaries wherever it can. Every
 * chunk knows where it sits in the source (`charStart`/`charEnd`, so a result
 * can be highlighted in the reader) and which headings it falls under
 * (`headingPath`, so a result reads "Notes on Thoreau › Wild apples", not
 * just an excerpt floating free).
 *
 * Chunks are a *derived* table: rebuilt from `document.text_md` whenever the
 * text changes, never edited.
 */

export interface Chunk { ord: number; headingPath: string; text: string; charStart: number; charEnd: number }

interface Block { start: number; end: number; heading: { level: number; title: string } | null }

function blocksOf(text: string): Block[] {
  const blocks: Block[] = [];
  const re = /\S[\s\S]*?(?=\n{2,}|$)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    const raw = m[0];
    const h = /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(raw.split('\n')[0]!);
    blocks.push({ start: m.index, end: m.index + raw.length, heading: h && !raw.includes('\n') ? { level: h[1]!.length, title: h[2]! } : null });
    if (m[0].length === 0) re.lastIndex += 1;
  }
  return blocks;
}

/** Cuts an over-long block at sentence ends into pieces no longer than `target`, keeping exact offsets. */
function splitBlock(text: string, block: Block, target: number): { start: number; end: number }[] {
  const raw = text.slice(block.start, block.end);
  const pieces: { start: number; end: number }[] = [];
  let from = 0;
  while (from < raw.length) {
    let to = Math.min(raw.length, from + target);
    if (to < raw.length) {
      const window = raw.slice(from, to);
      const sentenceEnd = Math.max(window.lastIndexOf('. '), window.lastIndexOf('? '), window.lastIndexOf('! '), window.lastIndexOf('\n'));
      if (sentenceEnd > target * 0.4) to = from + sentenceEnd + 1;
      else {
        const space = window.lastIndexOf(' ');
        if (space > target * 0.4) to = from + space;
      }
    }
    const piece = raw.slice(from, to);
    const lead = piece.length - piece.trimStart().length;
    pieces.push({ start: block.start + from + lead, end: block.start + to });
    from = to;
    while (from < raw.length && /\s/.test(raw[from]!)) from += 1;
  }
  return pieces.filter((p) => p.end > p.start);
}

export function chunkMarkdown(text: string, target = 1200, max = 1800): Chunk[] {
  const chunks: Chunk[] = [];
  const stack: { level: number; title: string }[] = [];
  const pathNow = () => stack.map((h) => h.title).join(' › ');

  let start = -1;
  let end = -1;
  let path = '';
  const flush = () => {
    if (start === -1) return;
    chunks.push({ ord: chunks.length, headingPath: path, text: text.slice(start, end), charStart: start, charEnd: end });
    start = -1;
    end = -1;
  };

  for (const block of blocksOf(text)) {
    if (block.heading) {
      while (stack.length && stack[stack.length - 1]!.level >= block.heading.level) stack.pop();
      stack.push(block.heading);
      // A new section starts a new chunk once the current one has some substance; a run of bare headings stays together.
      if (start !== -1 && end - start >= target * 0.4) flush();
    }
    const length = block.end - block.start;

    if (length > max) {
      flush();
      for (const piece of splitBlock(text, block, target)) {
        start = piece.start; end = piece.end; path = pathNow();
        flush();
      }
      continue;
    }
    if (start !== -1 && end - start + length > target) flush();
    if (start === -1) { start = block.start; path = pathNow(); }
    end = block.end;
  }
  flush();
  return chunks;
}

/** The headings a given character offset sits under, e.g. "Week three › On the loop" — worked out from the text itself, so a result is placed in its real section even when its chunk spans several. */
export function headingPathAt(text: string, offset: number): string {
  const stack: { level: number; title: string }[] = [];
  for (const block of blocksOf(text)) {
    if (block.start > offset) break;
    if (!block.heading) continue;
    while (stack.length && stack[stack.length - 1]!.level >= block.heading.level) stack.pop();
    stack.push(block.heading);
  }
  return stack.map((h) => h.title).join(' › ');
}
