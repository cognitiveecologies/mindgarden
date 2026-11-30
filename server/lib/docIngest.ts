import type { docs_v1 } from 'googleapis';

/**
 * Turning what the writer uploads or links into the one thing the rest of the
 * system reads: markdown text. Word files go docx → HTML (mammoth) → markdown
 * by a small converter of our own rather than mammoth's own markdown output,
 * which backslash-escapes punctuation all through ordinary prose ("1\.", "\_")
 * and would make every search excerpt and outline read as noise.
 */

export class IngestError extends Error {}

/** Tidy text as stored: LF line ends, no trailing spaces, at most one blank line between blocks. */
export function normalizeText(s: string): string {
  return s.replace(/\r\n?/g, '\n').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', mdash: '—', ndash: '–', hellip: '…' };

function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === '#') {
      const code = e[1]!.toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : m;
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

/** `list` names the top-level list an item belongs to (null = not a list item). */
interface Entry { text: string; list: string | null }

/** Adjacent list items sit on adjacent lines; everything else is separated by a blank line. */
function joinEntries(entries: Entry[]): string {
  let out = '';
  entries.forEach((e, i) => { out += (i === 0 ? '' : e.list !== null && e.list === entries[i - 1]!.list ? '\n' : '\n\n') + e.text; });
  return normalizeText(out);
}

/**
 * The subset of HTML mammoth emits (headings, paragraphs, lists, quotes,
 * bold/italic, line breaks, tables) → markdown. Not a general HTML importer.
 */
export function htmlToMarkdown(html: string): string {
  const entries: Entry[] = [];
  let buf = '';
  let prefix = '';
  let prefixList: string | null = null;
  let listSeq = 0;
  let currentList = '';
  const lists: { ordered: boolean; n: number }[] = [];
  let quote = 0;
  let row: string[] | null = null;

  const flush = () => {
    const text = buf.replace(/[ \t]+/g, ' ').replace(/ ?\n ?/g, '\n').trim();
    buf = '';
    if (text) entries.push({ text: `${'> '.repeat(quote)}${prefix}${text}`, list: prefixList });
    prefix = '';
    prefixList = null;
  };

  const re = /<(\/?)([a-z0-9]+)([^>]*)>|([^<]+)/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html))) {
    if (m[4] !== undefined) { buf += decodeEntities(m[4]); continue; }
    const closing = m[1] === '/';
    const tag = m[2]!.toLowerCase();
    if (/^h[1-6]$/.test(tag)) { if (!closing) { flush(); prefix = `${'#'.repeat(Number(tag[1]))} `; } else flush(); }
    else if (tag === 'p') flush();
    else if (tag === 'strong' || tag === 'b') buf += '**';
    else if (tag === 'em' || tag === 'i') buf += '*';
    else if (tag === 'br') buf += '\n';
    else if (tag === 'ul' || tag === 'ol') {
      flush();
      if (!closing) { if (lists.length === 0) { listSeq += 1; currentList = `l${listSeq}`; } lists.push({ ordered: tag === 'ol', n: 0 }); } else lists.pop();
    } else if (tag === 'li') {
      flush();
      if (!closing) {
        const l = lists[lists.length - 1];
        if (l) { l.n += 1; prefix = `${'  '.repeat(lists.length - 1)}${l.ordered ? `${l.n}. ` : '- '}`; prefixList = currentList; }
      }
    } else if (tag === 'blockquote') { flush(); quote = Math.max(0, quote + (closing ? -1 : 1)); }
    else if (tag === 'tr') {
      flush();
      if (!closing) row = [];
      else { const cells = (row ?? []).filter(Boolean); if (cells.length) entries.push({ text: cells.join(' | '), list: null }); row = null; }
    } else if ((tag === 'td' || tag === 'th') && closing && row) { row.push(buf.replace(/\s+/g, ' ').trim()); buf = ''; }
  }
  flush();
  return joinEntries(entries);
}

export interface ImportedText { title: string; textMd: string; kind: 'docx' | 'md' | 'txt' }

const baseName = (filename: string) => filename.replace(/^.*[\\/]/, '').replace(/\.[^.]+$/, '').trim() || 'Untitled';

/**
 * Caption files (WebVTT / SRT — what Zoom, Meet, Teams and most recorders export) → plain transcript text:
 * cue numbers, timestamps and markup are dropped, consecutive lines are joined, and a new paragraph starts
 * wherever the speaker changes (`<v Name>` tags, or a leading "Name:").
 */
export function captionsToTranscript(raw: string): string {
  const paragraphs: { speaker: string | null; text: string }[] = [];
  const lines = raw.replace(/\r\n?/g, '\n').replace(/^﻿/, '').split('\n');
  for (let line of lines) {
    line = line.trim();
    if (!line || /^WEBVTT/i.test(line) || /^(NOTE|STYLE|REGION)\b/.test(line)) continue;
    if (/^\d+$/.test(line)) continue; // SRT cue number
    if (/^(\d{1,2}:)?\d{1,2}:\d{2}[.,]\d{3}\s*-->/.test(line)) continue; // timestamp
    let speaker: string | null = null;
    const v = /^<v(?:\.[^ >]*)?\s+([^>]+)>/.exec(line);
    if (v) { speaker = v[1]!.trim(); line = line.replace(/^<v[^>]*>/, ''); }
    line = line.replace(/<\/?[^>]+>/g, '').trim();
    if (!line) continue;
    if (!speaker) { const m = /^([A-Z][\w .'’-]{0,40}):\s+(.*)$/.exec(line); if (m) { speaker = m[1]!.trim(); line = m[2]!; } }
    const last = paragraphs[paragraphs.length - 1];
    if (last && (speaker === null || speaker === last.speaker)) last.text += ` ${line}`;
    else paragraphs.push({ speaker, text: line });
  }
  return paragraphs.map((p) => (p.speaker ? `${p.speaker}: ${p.text}` : p.text)).join('\n\n');
}

/** An uploaded file's bytes → markdown text. Word (.docx), markdown, and plain text. */
export async function importFile(buffer: Buffer, filename: string): Promise<ImportedText> {
  const ext = (/\.([^.]+)$/.exec(filename)?.[1] ?? '').toLowerCase();
  if (ext === 'docx') {
    const mammoth = await import('mammoth');
    const { value } = await mammoth.convertToHtml({ buffer });
    const textMd = htmlToMarkdown(value);
    if (!textMd) throw new IngestError('That Word file has no text in it.');
    return { title: baseName(filename), textMd, kind: 'docx' };
  }
  if (ext === 'vtt' || ext === 'srt') {
    const textMd = normalizeText(captionsToTranscript(buffer.toString('utf8')));
    if (!textMd) throw new IngestError('That caption file has no text in it.');
    return { title: baseName(filename), textMd, kind: 'txt' };
  }
  if (ext === 'doc') throw new IngestError('Old .doc files can’t be read — open it in Word or Pages and save it as .docx first.');
  if (ext === 'md' || ext === 'markdown' || ext === 'txt' || ext === 'text' || ext === '') {
    const textMd = normalizeText(buffer.toString('utf8').replace(/^﻿/, ''));
    if (!textMd) throw new IngestError('That file is empty.');
    return { title: baseName(filename), textMd, kind: ext === 'md' || ext === 'markdown' ? 'md' : 'txt' };
  }
  throw new IngestError(`Can’t read .${ext} files here — use Word (.docx), markdown, plain text or a caption file (.vtt, .srt).`);
}

/* ------------------------------------------------------------------ *
 * Google Docs
 * ------------------------------------------------------------------ */

/** The document id out of a docs.google.com link (or a bare id). */
export function googleDocId(linkOrId: string): string | null {
  const s = linkOrId.trim();
  const m = /\/document\/(?:u\/\d+\/)?d\/([a-zA-Z0-9_-]{15,})/.exec(s);
  if (m) return m[1]!;
  return /^[a-zA-Z0-9_-]{25,}$/.test(s) ? s : null;
}

const HEADING_LEVEL: Record<string, number> = { TITLE: 1, HEADING_1: 1, HEADING_2: 2, HEADING_3: 3, HEADING_4: 4, HEADING_5: 4, HEADING_6: 4, SUBTITLE: 2 };
const ORDERED = new Set(['DECIMAL', 'ZERO_DECIMAL', 'ALPHA', 'UPPER_ALPHA', 'ROMAN', 'UPPER_ROMAN']);

function paragraphText(p: docs_v1.Schema$Paragraph): string {
  let out = '';
  for (const el of p.elements ?? []) {
    const run = el.textRun;
    if (!run?.content) continue;
    const text = run.content.replace(/\n$/, '').replace(/\u000b/g, '\n');
    if (!text) continue;
    const bold = run.textStyle?.bold;
    const italic = run.textStyle?.italic;
    if (text.trim() && (bold || italic)) {
      const marker = bold && italic ? '***' : bold ? '**' : '*';
      const lead = /^\s*/.exec(text)![0];
      const trail = /\s*$/.exec(text)![0];
      out += `${lead}${marker}${text.slice(lead.length, text.length - trail.length)}${marker}${trail}`;
    } else out += text;
  }
  return out.trim();
}

/** A Docs API document → markdown: headings, paragraphs, bulleted/numbered lists, bold/italic, tables as rows. */
export function googleDocToMarkdown(doc: docs_v1.Schema$Document): ImportedText {
  const entries: Entry[] = [];
  const counters = new Map<string, number>();

  const walk = (elements: docs_v1.Schema$StructuralElement[] | undefined) => {
    for (const el of elements ?? []) {
      if (el.table) {
        for (const r of el.table.tableRows ?? []) {
          const cells = (r.tableCells ?? []).map((c) => (c.content ?? []).map((x) => (x.paragraph ? paragraphText(x.paragraph) : '')).filter(Boolean).join(' ')).filter(Boolean);
          if (cells.length) entries.push({ text: cells.join(' | '), list: null });
        }
        continue;
      }
      const p = el.paragraph;
      if (!p) continue;
      const text = paragraphText(p);
      if (!text) continue;
      const level = HEADING_LEVEL[p.paragraphStyle?.namedStyleType ?? ''];
      if (level) { entries.push({ text: `${'#'.repeat(level)} ${text}`, list: null }); continue; }
      if (p.bullet) {
        const listId = p.bullet.listId ?? '';
        const nesting = p.bullet.nestingLevel ?? 0;
        const glyph = doc.lists?.[listId]?.listProperties?.nestingLevels?.[nesting]?.glyphType ?? '';
        const indent = '  '.repeat(nesting);
        if (ORDERED.has(glyph)) {
          const key = `${listId}:${nesting}`;
          const n = (counters.get(key) ?? 0) + 1;
          counters.set(key, n);
          entries.push({ text: `${indent}${n}. ${text}`, list: listId });
        } else entries.push({ text: `${indent}- ${text}`, list: listId });
        continue;
      }
      entries.push({ text, list: null });
    }
  };
  walk(doc.body?.content);

  const textMd = joinEntries(entries);
  if (!textMd) throw new IngestError('That Google Doc is empty.');
  return { title: doc.title?.trim() || 'Untitled', textMd, kind: 'md' };
}

/**
 * For uploads to the garden: anything `importFile` reads, plus PDF (text layer only — a scanned PDF has no text to
 * read, and says so rather than filing nothing). A saved chat or article is as likely to be a PDF as a Word file.
 */
export async function importForGarden(buffer: Buffer, filename: string): Promise<ImportedText> {
  const ext = (/\.([^.]+)$/.exec(filename)?.[1] ?? '').toLowerCase();
  if (ext !== 'pdf') return importFile(buffer, filename);
  const { extractText, getDocumentProxy } = await import('unpdf');
  let raw: string | string[];
  try {
    const pdf = await getDocumentProxy(new Uint8Array(buffer));
    raw = (await extractText(pdf, { mergePages: true })).text;
  } catch { throw new IngestError('Couldn’t read that PDF — it may be damaged or password-protected.'); }
  const textMd = normalizeText(Array.isArray(raw) ? raw.join('\n\n') : (raw ?? ''));
  if (textMd.replace(/\s/g, '').length < 20) throw new IngestError('That PDF has no readable text (it may be a scan). Copy the text out, or paste it instead.');
  return { title: baseName(filename), textMd, kind: 'txt' };
}
