import { z } from 'zod';
import * as store from '../quoteStore.ts';
import { claudeClient, type AiClient } from '../agents/oneshot.ts';

/**
 * "What you seem to love in their writing": for an author with enough craft highlights, one short note from Claude about
 * the patterns in the passages the writer kept. It is always shown as Claude's analysis (never as their words or the author's),
 * describes only what is visible in those passages, and is versioned — a new note replaces the shown one, the old stays.
 */

export const MIN_CRAFT = 5;
/** An existing note is refreshed only once the author has this many more highlights than when it was written. */
const REFRESH_AFTER = 10;

const schema = z.object({ note: z.string() });

const SYSTEM = `You write a short note for the writer about what they seem to love in one author's WRITING, from the passages of theirs they highlighted for how they are written. Write 70–130 words, addressed to them ("You keep marking…"), in plain analytical prose: name the two or three patterns that recur (a kind of image, a way of ending a sentence, a voice, a structural habit), with a few of the techniques the passages share. Only describe what is visible in the passages shown — never claim anything about the author's other work, their life or their intentions, and quote no more than a few words. No praise, no headings, no lists. Reply with ONLY JSON: {"note":"…"}.`;

export function validNote(note: string): string | null {
  const t = note.trim().replace(/\s+\n/g, '\n');
  return t.length >= 40 && t.length <= 1400 ? t : null;
}

export async function writeAuthorNotes(opts: { ai?: AiClient; progress?: (s: string) => void } = {}): Promise<{ written: number; kept: number }> {
  const ai = opts.ai ?? claudeClient;
  const todo = store.craftByAuthor(MIN_CRAFT).filter((a) => { const cur = store.currentAuthorNote(a.author); return !cur || a.quotes.length >= cur.quoteCount + REFRESH_AFTER; });
  let written = 0;
  for (const [i, a] of todo.entries()) {
    opts.progress?.(`Writing about what you love in ${a.author}… (${i + 1} of ${todo.length})`);
    const passages = a.quotes.slice(0, 40).map((q, n) => `${n + 1}. ${q.text.replace(/\s+/g, ' ').slice(0, 320)}${q.techniques.length ? `  [${q.techniques.join('; ')}]` : ''}${q.gloss ? `  (${q.gloss})` : ''}`).join('\n');
    const r = await ai.json(`Author: ${a.author} — ${a.quotes.length} highlighted passages (up to 40 shown).\n\n${passages}\n\nReply with ONLY the JSON.`, schema, { model: 'sonnet', system: SYSTEM });
    const note = validNote(r.note);
    if (note) { store.saveAuthorNote(a.author, note, a.quotes.length); written += 1; }
  }
  return { written, kept: store.listAuthorNotes().length - written };
}
