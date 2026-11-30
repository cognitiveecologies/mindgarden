import { z } from 'zod';
import * as quotes from '../quotes.ts';
import * as store from '../quoteStore.ts';
import { cosine } from './embeddings.ts';
import { claudeClient, type AiClient } from '../agents/oneshot.ts';

/**
 * Strands: threads that run across everything the writer has highlighted — fiction and nonfiction together — which is how a
 * thought in a novel can meet a thought in a science book. The grouping is done by code (seeded k-means over the quotes'
 * embeddings, so it is repeatable) and Claude only NAMES each group from its most central passages. Strands are versioned;
 * a rebuild keeps the previous ones.
 */

/** A small seeded PRNG (mulberry32), so the same quotes always give the same strands. */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

const dot = (a: Float32Array, b: Float32Array): number => cosine(a, b);

function normalise(v: Float32Array): Float32Array {
  let n = 0; for (const x of v) n += x * x; n = Math.sqrt(n) || 1;
  return v.map((x) => x / n) as Float32Array;
}

/** Spherical k-means with k-means++ seeding. Vectors are unit length, so similarity is a dot product. Returns, for each vector, its cluster index. */
export function kmeans(vecs: Float32Array[], k: number, seed = 7, iterations = 20): { assign: number[]; centroids: Float32Array[] } {
  const n = vecs.length;
  k = Math.max(1, Math.min(k, n));
  const rand = rng(seed);
  const centroids: Float32Array[] = [vecs[Math.floor(rand() * n)]!];
  const dist = new Float64Array(n).fill(Infinity);
  while (centroids.length < k) {
    const last = centroids[centroids.length - 1]!;
    let sum = 0;
    for (let i = 0; i < n; i += 1) { const d = 1 - dot(vecs[i]!, last); if (d < dist[i]!) dist[i] = d; sum += dist[i]! * dist[i]!; }
    let r = rand() * sum; let pick = n - 1;
    for (let i = 0; i < n; i += 1) { r -= dist[i]! * dist[i]!; if (r <= 0) { pick = i; break; } }
    centroids.push(vecs[pick]!);
  }
  const assign = new Array<number>(n).fill(0);
  for (let it = 0; it < iterations; it += 1) {
    let moved = 0;
    for (let i = 0; i < n; i += 1) {
      let best = 0; let bs = -Infinity;
      for (let c = 0; c < centroids.length; c += 1) { const s = dot(vecs[i]!, centroids[c]!); if (s > bs) { bs = s; best = c; } }
      if (assign[i] !== best) { assign[i] = best; moved += 1; }
    }
    const dims = vecs[0]!.length;
    const sums = centroids.map(() => new Float32Array(dims));
    const counts = new Array<number>(centroids.length).fill(0);
    for (let i = 0; i < n; i += 1) { const s = sums[assign[i]!]!; const v = vecs[i]!; for (let d = 0; d < dims; d += 1) s[d]! += v[d]!; counts[assign[i]!]! += 1; }
    for (let c = 0; c < centroids.length; c += 1) if (counts[c]! > 0) centroids[c] = normalise(sums[c]!);
    if (moved === 0) break;
  }
  return { assign, centroids };
}

/** The most strands shown. */
export const MAX_STRANDS = 30;
export const strandCount = (n: number): number => Math.max(12, Math.min(MAX_STRANDS, Math.round(Math.sqrt(n / 2))));
/**
 * Fiction clusters by character and plot (all of Blue's scenes land together), which is a book's storyline, not a thread across
 * your reading. So the quotes are grouped more finely than the strands wanted, and only groups that genuinely span several
 * books are kept (`spansBooks`); the single-book groups are dropped.
 */
export const clusterCount = (n: number): number => Math.max(24, Math.min(80, Math.round(2 * Math.sqrt(n / 2))));
export const MIN_BOOKS = 3;
export const MAX_BOOK_SHARE = 0.6;

/** Whether a group is a thread across several books: at least `MIN_BOOKS` of them, and no one book supplying most of it. */
export function spansBooks(works: (string | undefined)[]): boolean {
  const known = works.filter((w): w is string => !!w);
  if (known.length === 0) return true; // no book information: nothing to judge by
  const counts = new Map<string, number>();
  for (const w of known) counts.set(w, (counts.get(w) ?? 0) + 1);
  return counts.size >= MIN_BOOKS && Math.max(...counts.values()) / known.length <= MAX_BOOK_SHARE;
}
export const MIN_STRAND = 5;
export const MIN_QUOTES_FOR_STRANDS = 60;

const schema = z.object({ strands: z.array(z.object({ id: z.string(), title: z.string(), description: z.string().nullish() })) });
const SYSTEM = `You name threads running through the passages the writer has highlighted over the years, drawn from both fiction and nonfiction. Each group is a set of passages that are close in meaning. For each group give a short title (2–6 words, in plain terms — a theme or image, not a genre) and a one-sentence description (under 30 words) of what the passages share. Describe only what the passages show. Reply with ONLY JSON: {"strands":[{"id":"s1","title":"…","description":"…"}]}, using only the ids shown.`;

export interface Cluster { quoteIds: string[]; central: string[] }

/** Groups quotes by meaning; each group lists its members best-first and its most central passages. Pure given the vectors. */
export function cluster(ids: string[], vecs: Float32Array[], k = clusterCount(ids.length), seed = 7, workOf?: Map<string, string>): Cluster[] {
  const { assign, centroids } = kmeans(vecs, k, seed);
  const groups = new Map<number, { id: string; score: number }[]>();
  ids.forEach((id, i) => { const c = assign[i]!; groups.set(c, [...(groups.get(c) ?? []), { id, score: dot(vecs[i]!, centroids[c]!) }]); });
  return [...groups.values()].filter((g) => g.length >= MIN_STRAND && (!workOf || spansBooks(g.map((x) => workOf.get(x.id))))).map((g) => {
    const sorted = g.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id)).map((x) => x.id);
    return { quoteIds: sorted, central: sorted.slice(0, 12) };
  }).sort((a, b) => b.quoteIds.length - a.quoteIds.length || a.quoteIds[0]!.localeCompare(b.quoteIds[0]!));
}

export async function buildStrands(opts: { ai?: AiClient; progress?: (s: string) => void } = {}): Promise<{ strands: number; quotes: number }> {
  const ai = opts.ai ?? claudeClient;
  const emb = quotes.quoteEmbeddings();
  const ids = [...emb.keys()].sort();
  if (ids.length < MIN_QUOTES_FOR_STRANDS) return { strands: 0, quotes: ids.length };
  opts.progress?.(`Grouping ${ids.length.toLocaleString('en-GB')} highlights by meaning, keeping the threads that run across several books…`);
  const workOf = new Map(quotes.listQuotes({ limit: 100000 }).quotes.filter((q) => q.workId).map((q) => [q.id, q.workId!] as [string, string]));
  const clusters = cluster(ids, ids.map((id) => emb.get(id)!), clusterCount(ids.length), 7, workOf).slice(0, MAX_STRANDS);
  const byId = new Map(quotes.getQuotes(clusters.flatMap((c) => c.central)).map((q) => [q.id, q]));
  const named: { title: string; description: string; quoteIds: string[] }[] = [];
  for (let i = 0; i < clusters.length; i += 6) {
    const group = clusters.slice(i, i + 6);
    opts.progress?.(`Naming the strands… (${Math.min(i + 6, clusters.length)} of ${clusters.length})`);
    const prompt = group.map((c, n) => `Group s${n + 1} (${c.quoteIds.length} passages):\n${c.central.map((id) => byId.get(id)).filter((q): q is NonNullable<typeof q> => !!q).map((q) => `  · ${q.text.replace(/\s+/g, ' ').slice(0, 260)} — ${[q.author, q.work].filter(Boolean).join(', ')}`).join('\n')}`).join('\n\n');
    const answer = await ai.json(`${prompt}\n\nReply with ONLY the JSON.`, schema, { model: 'sonnet', system: SYSTEM });
    group.forEach((c, n) => {
      const a = answer.strands.find((s) => s.id === `s${n + 1}`);
      named.push({ title: a?.title.trim().slice(0, 70) || `Strand ${i + n + 1}`, description: a?.description?.trim().slice(0, 240) ?? '', quoteIds: c.quoteIds });
    });
  }
  store.saveStrands(named);
  return { strands: named.length, quotes: ids.length };
}
