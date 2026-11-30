import { resolve } from 'node:path';
import { env, pipeline, type FeatureExtractionPipeline } from '@huggingface/transformers';
import { DATA_DIR } from '../db.ts';

/**
 * Local sentence embeddings — no API key, no per-call cost, no network
 * after the first run. Every note gets embedded on save (see
 * `noteEmbeddings.ts`), and the draft editor's "Nearby thoughts" panel
 * embeds whatever paragraph you're writing to rank against them. 
 *
 * The first run downloads the model (~130MB) into `data/models/`, once.
 */

const MODEL = 'Xenova/bge-small-en-v1.5';
export const EMBEDDING_DIMS = 384;
export const EMBEDDING_MODEL = MODEL;

/**
 * BGE models are trained asymmetrically: passages are embedded bare, but a
 * *query* has to carry this instruction or retrieval quality drops
 * noticeably. Getting this wrong is silent — you just get worse hits — so
 * it lives here rather than at each call site.
 */
const QUERY_PREFIX = 'Represent this sentence for searching relevant passages: ';

// Keep the model inside data/ (gitignored) rather than scattering it through
// node_modules, so a reinstall doesn't mean a re-download.
env.cacheDir = resolve(DATA_DIR, 'models');

let extractorPromise: Promise<FeatureExtractionPipeline> | null = null;

function getExtractor(): Promise<FeatureExtractionPipeline> {
  if (!extractorPromise) {
    extractorPromise = pipeline('feature-extraction', MODEL) as Promise<FeatureExtractionPipeline>;
  }
  return extractorPromise;
}

/** True once the model is resident — lets a caller warn before a slow first embed. */
export function isModelLoaded(): boolean {
  return extractorPromise !== null;
}

async function encode(texts: string[]): Promise<Float32Array[]> {
  if (texts.length === 0) return [];
  const extractor = await getExtractor();
  // BGE pools on the CLS token, not the mean. `normalize` makes cosine
  // similarity a plain dot product later on.
  const output = await extractor(texts, { pooling: 'cls', normalize: true });
  const rows = output.tolist() as number[][];
  return rows.map((row) => Float32Array.from(row));
}

/** Embeds a note's own text for storage (bare — no query prefix). */
export async function embedNoteText(text: string): Promise<Float32Array> {
  const [vector] = await encode([text]);
  return vector;
}

/** Embeds many passages at once (bare — no query prefix), in modest batches so a long document doesn't hold the whole model output in memory. */
export async function embedPassages(texts: string[], batchSize = 16): Promise<Float32Array[]> {
  const out: Float32Array[] = [];
  for (let i = 0; i < texts.length; i += batchSize) out.push(...(await encode(texts.slice(i, i + batchSize))));
  return out;
}

/** Embeds a search query — note the asymmetric prefix described above. */
export async function embedQuery(text: string): Promise<Float32Array> {
  const [vector] = await encode([QUERY_PREFIX + text]);
  return vector;
}

/**
 * Cosine similarity. Both vectors are already unit-normalized by the
 * encoder, so this is a dot product; it does not re-normalize, and passing
 * an un-normalized vector will quietly give you a wrong number.
 */
export function cosine(a: Float32Array, b: Float32Array): number {
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += a[i] * b[i];
  return sum;
}
