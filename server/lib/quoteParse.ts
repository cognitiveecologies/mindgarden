import { z } from 'zod';
import type { AiClient } from '../agents/oneshot.ts';
import { excerptInText } from './textMatch.ts';
import type { QuoteCandidate, QuoteParseResult } from '../../shared/types.ts';

/**
 * Turns a pasted block into separate quotes. Claude only *finds* the quotations
 * (and any attribution the paste itself states); each quote it reports is kept
 * only if its text occurs, word for word, in the paste — anything else is
 * dropped and counted. 
 */

const SYSTEM = `You help a writer collect quotations by OTHER writers that matter to them. They paste a block of text — one or many quotations, perhaps with attributions such as "(Thoreau 2007, p. 45)", a source line, or a list. Find each separate quotation. Copy each one EXACTLY as it appears in the paste, character for character — do not correct, shorten, merge, paraphrase or fix punctuation. Report an author, work and page/locator only if the paste states them; otherwise null. Never invent attributions.`;

const schema = z.object({
  quotes: z.array(z.object({
    text: z.string(),
    author: z.string().nullable().optional(),
    work: z.string().nullable().optional(),
    locator: z.string().nullable().optional(),
    year: z.string().nullable().optional(),
  })),
});

export const MAX_PARSE_CHARS = 60_000;

export async function parseQuotes(paste: string, ai: AiClient): Promise<QuoteParseResult> {
  const text = paste.replace(/\r\n?/g, '\n').trim();
  const reply = await ai.json(
    `Here is the paste. Reply with ONLY JSON: {"quotes":[{"text":"…","author":null,"work":null,"locator":null,"year":null}]}\n\n<paste>\n${text}\n</paste>`,
    schema, { model: 'sonnet', system: SYSTEM },
  );
  const out: QuoteCandidate[] = [];
  let dropped = 0;
  const seen = new Set<string>();
  for (const q of reply.quotes) {
    const t = q.text.trim();
    if (!t) continue;
    if (!excerptInText(text, t)) { dropped += 1; continue; } // not actually in the paste
    const key = t.toLowerCase().replace(/\s+/g, ' ');
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ text: t, author: q.author?.trim() || null, work: q.work?.trim() || null, locator: q.locator?.trim() || null });
  }
  return { quotes: out, dropped };
}
