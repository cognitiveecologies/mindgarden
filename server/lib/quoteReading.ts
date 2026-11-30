import { z } from 'zod';
import * as store from '../quoteStore.ts';
import { claudeClient, type AiClient } from '../agents/oneshot.ts';
import { HIGHLIGHT_ROLES, TECHNIQUES, WORK_KINDS, type HighlightRole, type WorkKind } from '../../shared/quoteReading.ts';

/**
 * Understanding what the writer highlighted, in two steps — both with Claude only *judging* and code deciding what is kept:
 *  1. each WORK is classified (fiction / nonfiction / poetry / hybrid / other) from its title, author and a few highlights;
 *  2. each HIGHLIGHT is read with its work's kind in view, and marked `craft` (kept for how it is written) or `idea` (kept
 *     for what it says), with techniques / concept tags and, for craft, a short gloss.
 * The work's kind only sets the default role. Fiction is mostly highlighted for the writing and nonfiction for the idea,
 * but a philosophical line in a novel is an idea and a lyrical line in nature writing is craft — so every highlight is read.
 * Answers are validated against what exists: unknown ids ignored, only the fixed technique list accepted, unanswered
 * highlights keep their default, and a role the writer set themselves is never replaced (`store.applyReading`).
 */

/* ---------------- classifying works ---------------- */

const kindSchema = z.object({ works: z.array(z.object({ id: z.string(), kind: z.string(), genre: z.string().nullish(), year: z.string().nullish(), reason: z.string().nullish() })) });
export type KindAnswer = z.infer<typeof kindSchema>;

const KIND_SYSTEM = `You classify books and articles from the writer's reading, for a personal knowledge garden. For each work decide its KIND:
- fiction: novels, short stories, fantasy, romance, children's/YA fiction, plays.
- nonfiction: essays, science, history, philosophy, memoir, journalism, self-help, nature writing, academic work.
- poetry: poetry collections, verse, song lyrics.
- hybrid: work that is substantially BOTH literary and argumentative/scholarly (e.g. lyric essay, mythic retellings with commentary, philosophy written as poetry, creative nonfiction that is as much about style as claims). Use sparingly.
- other: anything else (reference, instructions, unclear).
Judge from the title, the author and the sample highlights. Also give a short genre ("YA fantasy", "nature writing", "pastoral poetry", "lyric essay") and the publication year if you are confident, otherwise null. Reply with ONLY JSON: {"works":[{"id":"w1","kind":"fiction","genre":"…","year":null,"reason":"one short clause"}]}.`;

export interface KindApplied { set: number; skipped: number }

/** Pure-ish: checks the answer against the works it was shown and records only valid kinds. */
export function applyKinds(answer: KindAnswer, ids: Map<string, string>): KindApplied {
  const out: KindApplied = { set: 0, skipped: 0 };
  for (const a of answer.works) {
    const id = ids.get(a.id);
    const kind = a.kind.trim().toLowerCase() as WorkKind;
    if (!id || !(WORK_KINDS as readonly string[]).includes(kind)) { out.skipped += 1; continue; }
    const year = a.year && /^\d{4}$/.test(a.year.trim()) ? a.year.trim() : null;
    if (store.setWorkKind(id, kind, 'claude', { genre: a.genre?.trim().slice(0, 60) || null, year, reason: a.reason?.trim().slice(0, 160) || null })) out.set += 1; else out.skipped += 1;
  }
  return out;
}

export async function classifyWorks(opts: { ai?: AiClient; progress?: (s: string) => void } = {}): Promise<KindApplied> {
  const ai = opts.ai ?? claudeClient;
  store.backfillWorks();
  const todo = store.unclassifiedWorks(3);
  const total: KindApplied = { set: 0, skipped: 0 };
  for (let i = 0; i < todo.length; i += 25) {
    const group = todo.slice(i, i + 25);
    opts.progress?.(`Working out what kind of writing each book is… (${Math.min(i + 25, todo.length)} of ${todo.length})`);
    const ids = new Map(group.map((w, n) => [`w${n + 1}`, w.id]));
    const prompt = group.map((w, n) => `w${n + 1}: “${w.title}”${w.author ? ` — ${w.author}` : ''}${w.category ? ` [${w.category}]` : ''}\n${w.samples.map((s) => `   · ${s.replace(/\s+/g, ' ')}`).join('\n')}`).join('\n\n');
    const answer = await ai.json(`${prompt}\n\nReply with ONLY the JSON.`, kindSchema, { model: 'sonnet', system: KIND_SYSTEM });
    const r = applyKinds(answer, ids);
    total.set += r.set; total.skipped += r.skipped;
  }
  return total;
}

/* ---------------- reading each highlight ---------------- */

const readSchema = z.object({
  highlights: z.array(z.object({
    id: z.string(), role: z.string().nullish(), techniques: z.array(z.string()).nullish(), concepts: z.array(z.string()).nullish(), gloss: z.string().nullish(),
  })),
});
export type ReadAnswer = z.infer<typeof readSchema>;

const READ_SYSTEM = `You read the passages the writer highlighted, one book at a time, to understand WHY they kept each one. They highlight for two different reasons:
- CRAFT: the passage is kept for how it is written — the image, the voice, the rhythm, the way a scene or sentence is built. They mostly do this with fiction and poetry, and sometimes with beautifully written nonfiction (nature writing, lyric essays).
- IDEA: the passage is kept for what it says — a claim, an argument, a fact, a way of seeing that matters to them. They mostly do this with nonfiction, and sometimes with a line in a novel that carries a real idea.
Each highlight is tagged with its book (W1, W2…, listed first with the book's kind) and a DEFAULT role. Follow the default unless the passage clearly says otherwise: a philosophical statement inside a novel is an idea; a lyrical, image-rich passage inside nature writing or philosophy is craft. If the writer wrote a note under the highlight, it is their own words about why they kept it — let an explicit note decide (a note about a technique or a "thing the author does" means craft; a note about a topic to research or a claim to think about means idea).
For a CRAFT highlight give 1–2 techniques, chosen ONLY from this list (exact spelling): ${TECHNIQUES.join('; ')}; and a gloss: one plain sentence (at most 25 words) saying what the passage does as writing — analytical, not praise, and never quoting the passage.
For an IDEA highlight give 1–3 concepts: short lower-case noun phrases naming what it is about ("attention", "mycorrhizal networks", "the hard problem"), and no gloss.
Reply with ONLY JSON: {"highlights":[{"id":"h1","role":"craft","techniques":["imagery & description"],"concepts":[],"gloss":"…"},{"id":"h2","role":"idea","techniques":[],"concepts":["…"],"gloss":null}]} — one entry per highlight, using only the ids shown.`;

export interface ReadApplied { read: number; flipped: number; unanswered: number; ignored: number }

/**
 * Applies a reading answer, trusting nothing in it: unknown ids ignored, a role must be craft/idea, techniques only from the
 * fixed list, concepts trimmed and capped, a gloss only on craft highlights. Highlights the answer skipped keep their default.
 */
export function applyReadAnswer(answer: ReadAnswer, shown: Map<string, { id: string; defaultRole: HighlightRole | null }>): ReadApplied {
  const out: ReadApplied = { read: 0, flipped: 0, unanswered: 0, ignored: 0 };
  const done = new Set<string>();
  for (const a of answer.highlights) {
    const h = shown.get(a.id);
    if (!h || done.has(a.id)) { out.ignored += 1; continue; }
    done.add(a.id);
    const role = (HIGHLIGHT_ROLES as readonly string[]).includes(a.role ?? '') ? (a.role as HighlightRole) : null;
    const techniques = role === 'craft' ? [...new Set((a.techniques ?? []).map((t) => t.trim().toLowerCase()).filter((t) => (TECHNIQUES as readonly string[]).includes(t)))].slice(0, 2) : [];
    const concepts = role === 'idea' || role === null ? [...new Set((a.concepts ?? []).map((c) => c.trim().toLowerCase().slice(0, 40)).filter(Boolean))].slice(0, 3) : [];
    const gloss = role === 'craft' ? (a.gloss?.trim().replace(/\s+/g, ' ').slice(0, 220) || null) : null;
    store.applyReading(h.id, { role, techniques, concepts, gloss });
    out.read += 1;
    if (role && h.defaultRole && role !== h.defaultRole) out.flipped += 1;
  }
  for (const [pid, h] of shown) if (!done.has(pid)) { store.markRead(h.id); out.unanswered += 1; }
  return out;
}

const CHUNK = 40;

/**
 * Reads up to `limit` unread highlights (in work order), `CHUNK` to a call — packing highlights from SEVERAL short books into one
 * call (each tagged with its book and that book's default role) instead of one call per book, since a book with three highlights
 * cost as much as one with forty. Returns counts; call again until it returns 0.
 */
export async function readHighlights(opts: { limit: number; ai?: AiClient; progress?: (s: string) => void }): Promise<ReadApplied> {
  const ai = opts.ai ?? claudeClient;
  const total: ReadApplied = { read: 0, flipped: 0, unanswered: 0, ignored: 0 };
  const items = store.unreadQuotes(opts.limit).flatMap((g) => g.quotes.map((q) => ({ work: g.work, q })));
  for (let i = 0; i < items.length; i += CHUNK) {
    const chunk = items.slice(i, i + CHUNK);
    const works = [...new Map(chunk.map((it) => [it.work.id, it.work])).values()];
    const tag = new Map(works.map((w, k) => [w.id, `W${k + 1}`]));
    opts.progress?.(`Reading the highlights from ${works.length === 1 ? `“${works[0]!.title}”` : `${works.length} books`}… (${Math.min(i + CHUNK, items.length)} of ${items.length} in this pass)`);
    const shown = new Map(chunk.map((it, n) => [`h${n + 1}`, { id: it.q.id, defaultRole: it.q.defaultRole }]));
    const head = works.map((w) => `${tag.get(w.id)}: “${w.title}”${w.author ? ` by ${w.author}` : ''} — kind: ${w.kind ?? 'unknown'}${w.genre ? ` (${w.genre})` : ''}`).join('\n');
    const body = chunk.map((it, n) => `h${n + 1} [${tag.get(it.work.id)}${it.q.defaultRole ? `, default: ${it.q.defaultRole}` : ', no default — decide'}]: ${it.q.text.replace(/\s+/g, ' ').slice(0, 800)}${it.q.note ? `\n   The writer’s own note under it: ${it.q.note.replace(/\s+/g, ' ')}` : ''}`).join('\n');
    const answer = await ai.json(`Works:\n${head}\n\nHighlights (each tagged with its work and that work's default role):\n${body}\n\nReply with ONLY the JSON.`, readSchema, { model: 'sonnet', system: READ_SYSTEM });
    const r = applyReadAnswer(answer, shown);
    for (const k of Object.keys(total) as (keyof ReadApplied)[]) total[k] += r[k];
  }
  return total;
}
