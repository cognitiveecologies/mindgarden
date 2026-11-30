import * as alex from '../garden.ts';
import { cosine, embedPassages, embedQuery, EMBEDDING_MODEL } from './embeddings.ts';
import type { GardenSearchHit } from '../../shared/types.ts';

/** Search over the garden entries by meaning. Entries are embedded whenever they change (and any missing ones just before a search). */

export interface EntryEmbedder {
  passages(texts: string[]): Promise<Float32Array[]>;
  query(text: string): Promise<Float32Array>;
}
export const liveEmbedder: EntryEmbedder = { passages: (t) => embedPassages(t), query: (t) => embedQuery(t) };

/** Embeds every entry that has no current vector. `only` restricts it to those ids (after a paste). */
export async function ensureEntryEmbeddings(embed: EntryEmbedder = liveEmbedder, only?: string[]): Promise<void> {
  const have = alex.entryEmbeddings();
  const wanted = new Set(only);
  const missing = alex.listEntries().filter((e) => (only ? wanted.has(e.id) : !have.has(e.id)));
  if (missing.length === 0) return;
  const vecs = await embed.passages(missing.map((e) => alex.entryEmbeddingText(e)));
  missing.forEach((e, i) => alex.upsertEntryEmbedding(e.id, vecs[i]!, EMBEDDING_MODEL));
}

export async function searchEntries(query: string, limit = 8, embed: EntryEmbedder = liveEmbedder, minScore = 0.35): Promise<GardenSearchHit[]> {
  if (!query.trim()) return [];
  await ensureEntryEmbeddings(embed);
  const vectors = alex.entryEmbeddings();
  if (vectors.size === 0) return [];
  const q = await embed.query(query);
  const sections = alex.listSections(true);
  const entries = new Map(alex.listEntries().map((e) => [e.id, e]));
  return [...vectors]
    .map(([id, v]) => ({ id, score: cosine(q, v) }))
    .filter((x) => x.score >= minScore && entries.has(x.id))
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((x) => ({ entry: entries.get(x.id)!, sectionPath: alex.sectionPath(entries.get(x.id)!.sectionId, sections), score: x.score }));
}
