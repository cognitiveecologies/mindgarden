import { z } from 'zod';
import * as garden from '../garden.ts';
import * as quotes from '../quotes.ts';
import { cosine, embedPassages, embedQuery } from './embeddings.ts';
import { claudeClient, type AiClient } from '../agents/oneshot.ts';
import { TopK } from './topK.ts';
import type { Quote } from '../../shared/types.ts';

/**
 * Choosing the few quotes worth showing under each section. The quote bank can
 * hold thousands of highlights; a section shows at most three. Embeddings
 * narrow the bank to ~20 candidates per section, then Claude (sonnet) picks the
 * ones that really bear on it — and answers only with *numbers* from the list
 * it was shown, so nothing can be invented or altered.
 */

export const PER_SECTION = 3;

/**
 * What may headline a section of the textbook: highlights kept for what they SAY. One kept for how it is written (craft)
 * belongs in the writing-I-loved view, not under a section about an idea — unless it is a line that stands entirely alone.
 */
export const isFeaturable = (q: Pick<Quote, 'role' | 'techniques'>): boolean => q.role !== 'craft' || !!q.techniques?.includes('the line that stands alone');
const CANDIDATES = 20;
const MIN_SCORE = 0.5;

export interface EmbedFns { passages(t: string[]): Promise<Float32Array[]>; query(t: string): Promise<Float32Array> }
const liveEmbed: EmbedFns = { passages: (t) => embedPassages(t), query: (t) => embedQuery(t) };

export async function embedAllQuotes(embed: EmbedFns = liveEmbed, progress?: (s: string) => void): Promise<number> {
  let done = 0;
  for (let batch = quotes.quotesWithoutEmbedding(200); batch.length; batch = quotes.quotesWithoutEmbedding(200)) {
    const vecs = await embed.passages(batch.map((q) => q.text.slice(0, 1800)));
    batch.forEach((q, i) => quotes.setQuoteEmbedding(q.id, vecs[i]!));
    done += batch.length;
    progress?.(`Embedding the quote bank… ${done.toLocaleString('en-GB')} so far`);
  }
  return done;
}

/** What a section is about, as one passage of text to compare quotes against. */
export function sectionText(sectionId: string, sections = garden.listSections(), entries = garden.listEntries()): string {
  const s = sections.find((x) => x.id === sectionId)!;
  const ids = new Set<string>([sectionId]);
  for (let grew = true; grew;) { grew = false; for (const c of sections) if (c.parentId && ids.has(c.parentId) && !ids.has(c.id)) { ids.add(c.id); grew = true; } }
  const mine = entries.filter((e) => e.sectionId === sectionId);
  return [garden.sectionPath(sectionId, sections), s.introMd, ...mine.slice(0, 12).map((e) => `${e.title}. ${e.concepts.join(', ')}. ${e.bodyMd.slice(0, 160)}`)].join('\n').slice(0, 1800);
}

const answerSchema = z.object({ sections: z.array(z.object({ id: z.string(), picks: z.array(z.number().int()) })) });

/** Pure: which candidate quotes the answer picked for a section, only from the numbers it was shown. */
export function chooseFeatured(candidates: Quote[], picks: number[] | undefined): Quote[] {
  const seen = new Set<number>();
  const out: Quote[] = [];
  for (const n of picks ?? []) {
    if (!Number.isInteger(n) || n < 1 || n > candidates.length || seen.has(n)) continue;
    seen.add(n); out.push(candidates[n - 1]!);
    if (out.length >= PER_SECTION) break;
  }
  return out;
}

const SYSTEM = `You choose which quotations, from a bank of other writers' words, are worth showing under a section of a textbook of the writer's mind. For each section you are given a numbered list of candidate quotations found by similarity. Choose 0 to ${PER_SECTION} that genuinely bear on what the section is about — vivid, apt, or illuminating — and skip any that merely share a word. Choosing none is fine. Reply with ONLY JSON, using only the numbers shown: {"sections":[{"id":"s1","picks":[3,7]}]}.`;

export async function featureSections(opts: { ai?: AiClient; embed?: EmbedFns; progress?: (s: string) => void } = {}): Promise<{ sections: number; featured: number }> {
  const ai = opts.ai ?? claudeClient;
  const embed = opts.embed ?? liveEmbed;
  await embedAllQuotes(embed, opts.progress);
  const vecs = quotes.quoteEmbeddings();
  if (vecs.size === 0) return { sections: 0, featured: 0 };
  const sections = garden.listSections();
  const entries = garden.listEntries();
  const withEntries = sections.filter((s) => entries.some((e) => e.sectionId === s.id));
  const quoteById = new Map(quotes.listQuotes({ limit: 100000 }).quotes.filter(isFeaturable).map((q) => [q.id, q]));

  const jobs: { id: string; sectionId: string; candidates: Quote[] }[] = [];
  for (const [i, s] of withEntries.entries()) {
    opts.progress?.(`Finding quotes for “${s.title}”… (${i + 1} of ${withEntries.length})`);
    const v = await embed.query(sectionText(s.id, sections, entries));
    const top = new TopK<string>(CANDIDATES);
    for (const [id, qv] of vecs) top.consider(id, cosine(v, qv));
    const candidates = top.results().filter((r) => r.score >= MIN_SCORE).map((r) => quoteById.get(r.item)).filter((q): q is Quote => !!q);
    if (candidates.length) jobs.push({ id: `s${jobs.length + 1}`, sectionId: s.id, candidates });
    else quotes.setFeatured(s.id, []);
  }

  let featured = 0;
  for (let i = 0; i < jobs.length; i += 4) {
    const group = jobs.slice(i, i + 4);
    opts.progress?.(`Choosing the best quotes… (${Math.min(i + 4, jobs.length)} of ${jobs.length} sections)`);
    const prompt = group.map((j) => `Section ${j.id}: ${sectionText(j.sectionId, sections, entries).slice(0, 600)}\nCandidates:\n${j.candidates.map((q, n) => `${n + 1}. “${q.text.replace(/\s+/g, ' ').slice(0, 500)}” — ${[q.author, q.work].filter(Boolean).join(', ')}`).join('\n')}`).join('\n\n');
    const answer = await ai.json(`${prompt}\n\nReply with ONLY the JSON.`, answerSchema, { model: 'sonnet', system: SYSTEM });
    for (const j of group) {
      const chosen = chooseFeatured(j.candidates, answer.sections.find((s) => s.id === j.id)?.picks);
      quotes.setFeatured(j.sectionId, chosen.map((q) => q.id));
      featured += chosen.length;
    }
  }
  return { sections: withEntries.length, featured };
}
