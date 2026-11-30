import 'dotenv/config';
import { getDb, openDb, setSetting } from '../server/db.ts';
import * as garden from '../server/garden.ts';
import * as sources from '../server/sources.ts';
import * as margins from '../server/margins.ts';
import * as quotes from '../server/quotes.ts';
import * as store from '../server/quoteStore.ts';
import * as projects from '../server/projects.ts';
import { saveThemes } from '../server/lib/views.ts';
import { ensureEntryEmbeddings } from '../server/lib/gardenSearch.ts';
import { embedAllQuotes } from '../server/lib/quoteFeature.ts';
import type { GardenEntry } from '../shared/types.ts';
import type { HighlightRole, WorkKind } from '../shared/quoteReading.ts';

/**
 * `npm run seed` — fills ./data with a small invented garden so every page has something on it: a few domains of
 * textbook entries condensed from public-domain works (Darwin, Lyell, Hutton, Mendel, White, Thoreau), a short piece
 * of the "writer's" own (invented) writing placed in the margin, a bank of quotations from public-domain books and
 * poems (quoted exactly), a project and a Themes view.
 *
 * It makes no Claude calls: everything Claude would normally write is written here. Entry and quote embeddings are
 * computed locally (the first run downloads a ~130 MB model into data/models/).
 *
 * Refuses to run on a garden that already has anything in it.
 */

openDb();

if (garden.listEntries().length > 0 || sources.listSources().length > 0) {
  console.error('The garden already has something in it. Seeding only works on an empty one (delete ./data to start again).');
  process.exit(1);
}

const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString();

setSetting('interests', 'How living things and landscapes change over long stretches of time; the history of natural history; close observation of one place; the craft of nature writing. Keep the arguments and who made them; compress general background.');
setSetting('budget', '60000');

/* ------------------------------------------------------------------ *
 * Domains
 * ------------------------------------------------------------------ */

const w = garden.writerCtx();
const biology = garden.createSection({ parentId: null, title: 'Biology', introMd: 'How living things change and how they make their surroundings.' }, w);
const evolution = garden.createSection({ parentId: biology.id, title: 'Evolution and heredity', introMd: 'Variation, selection and inheritance.' }, w);
const ecology = garden.createSection({ parentId: biology.id, title: 'Ecology', introMd: 'Living things in relation to each other and to the ground they live on.' }, w);
const earth = garden.createSection({ parentId: null, title: 'Earth science', introMd: 'The age of the earth and the forces that shape it.' }, w);
const literature = garden.createSection({ parentId: null, title: 'Literature', introMd: 'Writing about the natural world, and how it is done.' }, w);
const natureWriting = garden.createSection({ parentId: literature.id, title: 'Nature writing', introMd: 'Writers who made close attention to one place into a form.' }, w);

/* ------------------------------------------------------------------ *
 * Found material, distilled into entries (as the librarian would have filed it)
 * ------------------------------------------------------------------ */

interface Paste {
  title: string; text: string; age: number; reply: string;
  entries: { section: string; title: string; body: string; authors: string[]; concepts: string[]; ref: { author: string; title: string; year: string }; era: { start: number; end?: number; label: string } }[];
}

const pastes: Paste[] = [
  {
    title: 'Summary: Darwin, On the Origin of Species', age: 40,
    text: 'A study-guide summary of On the Origin of Species (1859). Darwin argues that individuals within a species vary, that more are born than can survive, and that variations which help survival tend to be passed on. Over many generations this "natural selection" accumulates small differences into new varieties and species. He ends with the image of an entangled bank, where plants, birds, insects and worms, all very different and all dependent on each other, have been produced by laws acting around us.',
    reply: 'Filed two entries: **Natural selection** under Evolution and heredity, and **The entangled bank** under Ecology. Cut the study-guide framing.',
    entries: [
      { section: evolution.id, title: 'Natural selection', body: 'Darwin argues that individuals in a species **vary**, that more are born than can survive, and that variations which help an individual survive tend to be inherited. Over many generations this process, which he calls **natural selection**, accumulates small differences into new varieties and eventually new species.', authors: ['Charles Darwin'], concepts: ['natural selection', 'variation'], ref: { author: 'Charles Darwin', title: 'On the Origin of Species', year: '1859' }, era: { start: 1859, label: 'Victorian natural history' } },
      { section: ecology.id, title: 'The entangled bank', body: 'Darwin closes the *Origin* with a bank crowded with plants, singing birds, insects and worms: very different forms, all dependent on one another, all produced by the same laws still acting around us. The image makes ecology and evolution one picture: relationship now, and the history that made it.', authors: ['Charles Darwin'], concepts: ['interdependence'], ref: { author: 'Charles Darwin', title: 'On the Origin of Species', year: '1859' }, era: { start: 1859, label: 'Victorian natural history' } },
    ],
  },
  {
    title: 'Notes from a lecture on earthworms', age: 33,
    text: 'Darwin\'s last book, The Formation of Vegetable Mould through the Action of Worms (1881), measured how earthworms bury stones and ruins by bringing soil to the surface in their castings. He estimated tons of earth per acre passed through worms each year, and argued that these "lowly organised creatures" had played a large part in the history of the world.',
    reply: 'Added **Earthworms and the making of soil** under Ecology.',
    entries: [
      { section: ecology.id, title: 'Earthworms and the making of soil', body: 'In his last book Darwin measured how earthworms, bringing soil up in their castings, slowly bury stones and even ruins. He estimated that tons of earth per acre pass through worms each year, and argued that these "lowly organised" animals have shaped the surface of the world. The point is about scale: tiny, constant actions add up to large change.', authors: ['Charles Darwin'], concepts: ['soil', 'slow change'], ref: { author: 'Charles Darwin', title: 'The Formation of Vegetable Mould through the Action of Worms', year: '1881' }, era: { start: 1881, label: 'Victorian natural history' } },
    ],
  },
  {
    title: 'Chatbot answer: Hutton, Lyell and deep time', age: 25,
    text: 'Great question! James Hutton (Theory of the Earth, 1788) argued that rocks form and erode in endless cycles, finding "no vestige of a beginning, no prospect of an end." Charles Lyell\'s Principles of Geology (1830–33) turned this into uniformitarianism: the processes we see now, acting over immense time, explain the earth\'s features. Darwin read Lyell on the Beagle voyage. Let me know if you want more!',
    reply: 'Filed **Deep time** and **Uniformitarianism** under Earth science. Cut the greeting and the offer of more.',
    entries: [
      { section: earth.id, title: 'Deep time', body: 'Hutton argued that rocks are laid down, raised and worn away in cycles so long that, as he put it, he found "no vestige of a beginning, no prospect of an end". The earth\'s age stops being a few thousand years and becomes something hard to imagine at all.', authors: ['James Hutton'], concepts: ['deep time'], ref: { author: 'James Hutton', title: 'Theory of the Earth', year: '1788' }, era: { start: 1788, label: 'Scottish Enlightenment' } },
      { section: earth.id, title: 'Uniformitarianism', body: 'Lyell argued that the processes acting now (erosion, deposition, slow uplift) are enough to explain the earth\'s features, given enough time. No special catastrophes are needed. The source notes that Darwin read Lyell on the *Beagle*.', authors: ['Charles Lyell'], concepts: ['uniformitarianism', 'slow change'], ref: { author: 'Charles Lyell', title: 'Principles of Geology', year: '1830' }, era: { start: 1830, end: 1833, label: '1830s geology' } },
    ],
  },
  {
    title: 'Article: Mendel\'s peas', age: 18,
    text: 'Gregor Mendel crossed pea plants for eight years and counted the offspring. Traits such as seed colour did not blend; they reappeared in steady ratios (about 3:1 in the second generation), which he explained with paired "factors", one from each parent. Published in 1866, the work was largely ignored until 1900.',
    reply: 'Added **Inheritance in discrete units** under Evolution and heredity.',
    entries: [
      { section: evolution.id, title: 'Inheritance in discrete units', body: 'Crossing pea plants and counting the offspring, Mendel found that traits such as seed colour do not blend but reappear in steady ratios, about 3:1 in the second generation. He explained this with paired "factors", one from each parent. Published in 1866, the work was largely overlooked until 1900.', authors: ['Gregor Mendel'], concepts: ['heredity'], ref: { author: 'Gregor Mendel', title: 'Experiments on Plant Hybridization', year: '1866' }, era: { start: 1866, label: '1860s biology' } },
    ],
  },
  {
    title: 'Introduction to two nature writers', age: 10,
    text: 'Gilbert White, curate of Selborne, wrote letters to two naturalists for over twenty years, recording arrivals of swifts, the habits of tortoises and the weather of one parish (The Natural History of Selborne, 1789). Henry David Thoreau lived for two years at Walden Pond (1845–47) and in Walden (1854) mixed precise observation of the pond, its ice and its animals with an argument for living deliberately.',
    reply: 'Filed **One parish, watched for decades** and **Walden** under Nature writing.',
    entries: [
      { section: natureWriting.id, title: 'One parish, watched for decades', body: 'Gilbert White recorded the natural history of a single parish in letters written over more than twenty years: when the swifts arrived, how a tortoise prepared for winter, what the weather did. Repetition is the method: a place watched long enough shows more variety than a wider survey.', authors: ['Gilbert White'], concepts: ['close observation'], ref: { author: 'Gilbert White', title: 'The Natural History of Selborne', year: '1789' }, era: { start: 1789, label: 'Georgian natural history' } },
      { section: natureWriting.id, title: 'Walden', body: 'Thoreau lived for two years beside Walden Pond and wrote it up as both a record and an argument. Measurements of the pond\'s depth, the timing of its ice and the habits of its animals sit beside the case for living deliberately and simply.', authors: ['Henry David Thoreau'], concepts: ['close observation', 'simplicity'], ref: { author: 'Henry David Thoreau', title: 'Walden', year: '1854' }, era: { start: 1845, end: 1854, label: 'American Transcendentalism' } },
    ],
  },
];

const entries: Record<string, GardenEntry> = {};
for (const p of pastes) {
  const { source } = sources.createSource({ kind: 'found', title: p.title, textMd: p.text, origin: 'paste' });
  const turn = garden.createTurn({ kind: 'paste', sourceId: source.id, sourceLabel: p.title });
  const ctx = { actor: 'claude' as const, turnId: turn.id };
  for (const e of p.entries) {
    entries[e.title] = garden.createEntry({ sectionId: e.section, title: e.title, bodyMd: e.body, authors: e.authors, concepts: e.concepts, references: [e.ref], era: e.era }, ctx);
  }
  garden.finishTurn(turn.id, p.reply);
  getDb().prepare('UPDATE source SET created_at = ? WHERE id = ?').run(daysAgo(p.age), source.id);
  getDb().prepare('UPDATE turn SET created_at = ?, finished_at = ? WHERE id = ?').run(daysAgo(p.age), daysAgo(p.age), turn.id);
}

/* ------------------------------------------------------------------ *
 * The writer's own writing, placed in the margin (invented)
 * ------------------------------------------------------------------ */

const walk = `Shore walk, low tide

The limpets on the north rock were all back in their scars by the time the tide turned. Each one goes out to graze and comes home to the same spot, worn to fit its shell. Slow, repeated movement makes a mark in stone.

The pools higher up the shore are warmer and saltier than the ones near the water. Same rock, same morning, completely different communities. It feels like walking from one neighbourhood to the next.

What if a tide pool is a small city? Each pool its own rules, its own residents, connected twice a day by the sea.`;
const { source: mine } = sources.createSource({ kind: 'mine', title: 'Shore walk, low tide', textMd: walk, origin: 'paste', writtenOn: daysAgo(6).slice(0, 10) });
const marginTurn = garden.createTurn({ kind: 'margin', sourceId: mine.id, sourceLabel: mine.title });
const paragraph = (start: string) => {
  const at = walk.indexOf(start);
  const end = walk.indexOf('\n\n', at) === -1 ? walk.length : walk.indexOf('\n\n', at);
  const text = walk.slice(at, end);
  return { key: margins.unitKey(mine.id, at, text), start: at, end, text };
};
margins.addMargin({ turnId: marginTurn.id, sourceId: mine.id, unit: paragraph('The limpets'), entryId: entries['Earthworms and the making of soil']!.id, ownEntryId: null, sectionHintId: null, gist: 'Small, repeated movements wearing a lasting mark, like the worms.' });
margins.addMargin({ turnId: marginTurn.id, sourceId: mine.id, unit: paragraph('The pools higher'), entryId: entries['The entangled bank']!.id, ownEntryId: null, sectionHintId: null, gist: 'Neighbouring pools hold different communities.' });
const ownIdea = margins.createOwnEntry({ sectionId: ecology.id, title: 'A tide pool as a small city', gist: 'Each pool its own community, joined to the others twice a day by the tide.', turnId: marginTurn.id });
margins.addMargin({ turnId: marginTurn.id, sourceId: mine.id, unit: paragraph('What if a tide pool'), entryId: null, ownEntryId: ownIdea, sectionHintId: ecology.id, gist: 'Tide pools as cities.' });
garden.finishTurn(marginTurn.id, 'Placed two passages beside **Earthworms and the making of soil** and **The entangled bank**, and kept one idea of your own: *A tide pool as a small city*.');

/* ------------------------------------------------------------------ *
 * The quote bank — public-domain works, quoted exactly
 * ------------------------------------------------------------------ */

interface Q { text: string; author: string; work: string; locator?: string; kind: WorkKind; role: HighlightRole; techniques?: string[]; concepts?: string[]; gloss?: string; entry?: string; note?: string }
const bank: Q[] = [
  { text: 'There is grandeur in this view of life, with its several powers, having been originally breathed into a few forms or into one; and that, whilst this planet has gone cycling on according to the fixed law of gravity, from so simple a beginning endless forms most beautiful and most wonderful have been, and are being, evolved.', author: 'Charles Darwin', work: 'On the Origin of Species', locator: 'ch. XIV', kind: 'nonfiction', role: 'idea', concepts: ['natural selection'], entry: 'Natural selection' },
  { text: 'It is interesting to contemplate an entangled bank, clothed with many plants of many kinds, with birds singing on the bushes, with various insects flitting about, and with worms crawling through the damp earth,', author: 'Charles Darwin', work: 'On the Origin of Species', locator: 'ch. XIV', kind: 'nonfiction', role: 'craft', techniques: ['imagery & description', 'rhythm & sound'], gloss: 'A long, accumulating list builds the crowded bank clause by clause before the argument arrives.', entry: 'The entangled bank' },
  { text: 'It may be doubted whether there are many other animals which have played so important a part in the history of the world, as have these lowly organised creatures.', author: 'Charles Darwin', work: 'The Formation of Vegetable Mould through the Action of Worms', locator: 'ch. VII', kind: 'nonfiction', role: 'idea', concepts: ['soil', 'slow change'], entry: 'Earthworms and the making of soil', note: 'Same as the limpets: small, constant, enormous in the end.' },
  { text: 'all nature is so full, that that district produces the greatest variety which is the most examined.', author: 'Gilbert White', work: 'The Natural History of Selborne', locator: 'Letter XX to Daines Barrington', kind: 'nonfiction', role: 'idea', concepts: ['close observation'], entry: 'One parish, watched for decades' },
  { text: 'I went to the woods because I wished to live deliberately, to front only the essential facts of life, and see if I could not learn what it had to teach, and not, when I came to die, discover that I had not lived.', author: 'Henry David Thoreau', work: 'Walden', locator: '“Where I Lived, and What I Lived For”', kind: 'nonfiction', role: 'idea', concepts: ['simplicity'], entry: 'Walden' },
  { text: 'A lake is the landscape’s most beautiful and expressive feature. It is earth’s eye; looking into which the beholder measures the depth of his own nature.', author: 'Henry David Thoreau', work: 'Walden', locator: '“The Ponds”', kind: 'nonfiction', role: 'craft', techniques: ['imagery & description', 'the line that stands alone'], gloss: 'A plain claim turns into a metaphor in the second sentence, and the metaphor turns back on the reader.' },
  { text: 'Heaven is under our feet as well as over our heads.', author: 'Henry David Thoreau', work: 'Walden', locator: '“The Pond in Winter”', kind: 'nonfiction', role: 'craft', techniques: ['the line that stands alone'], gloss: 'A balanced line that reverses the usual direction of looking.' },
  { text: '“Hope” is the thing with feathers –\nThat perches in the soul –', author: 'Emily Dickinson', work: 'Poems', locator: 'Second Series, 1891', kind: 'poetry', role: 'craft', techniques: ['imagery & description', 'rhythm & sound'], gloss: 'An abstract word is made a small bird in a single definition-like line.' },
  { text: 'Glory be to God for dappled things –', author: 'Gerard Manley Hopkins', work: 'Poems', locator: '“Pied Beauty”', kind: 'poetry', role: 'craft', techniques: ['rhythm & sound'], gloss: 'The stressed, compressed opening sets up a list poem of mottled things.' },
  { text: 'All things counter, original, spare, strange;', author: 'Gerard Manley Hopkins', work: 'Poems', locator: '“Pied Beauty”', kind: 'poetry', role: 'craft', techniques: ['rhythm & sound', 'the line that stands alone'], gloss: 'Four adjectives, no verb: the line works as a list and a manifesto.' },
];

const { ids } = quotes.addQuotes(bank.map((q) => ({ text: q.text, author: q.author, work: q.work, locator: q.locator ?? null, category: 'books' })));
store.backfillWorks();
for (const work of store.listWorks()) {
  const q = bank.find((b) => b.work === work.title && b.author === work.author);
  if (q) store.setWorkKind(work.id, q.kind, 'claude', { genre: q.kind === 'poetry' ? 'lyric poetry' : 'natural history', reason: q.kind === 'poetry' ? 'a collection of poems' : 'a work of natural history' });
}
bank.forEach((q, i) => {
  const id = ids[i]!;
  store.applyReading(id, { role: q.role, techniques: q.techniques ?? [], concepts: q.concepts ?? [], gloss: q.gloss ?? null });
  if (q.note) getDb().prepare('UPDATE quote SET note_text = ?, note_placed_at = ? WHERE id = ?').run(q.note, new Date().toISOString(), id);
  if (q.entry) store.linkQuoteToEntry(id, entries[q.entry]!.id, null);
  if (q.role === 'idea') store.markDistilled([id], null);
});
quotes.setFeatured(natureWriting.id, [ids[3]!, ids[5]!]);
quotes.setFeatured(ecology.id, [ids[1]!]);
quotes.setFeatured(evolution.id, [ids[0]!]);
store.saveAuthorNote('Henry David Thoreau', 'Most of these highlights start from something measured and finish somewhere larger. They are short, and the larger thing tends to arrive late.', 3);

/* ------------------------------------------------------------------ *
 * A project and the Themes view
 * ------------------------------------------------------------------ */

const survey = projects.createProject({ title: 'Tide pool survey', briefMd: 'A year of monthly visits to the same six rock pools, recording what lives in each and how it changes with the seasons. Partly science, partly a writing project.' });
projects.updateProject(survey.id, { summaryMd: 'A year-long survey of six rock pools: which species live in each, how communities differ between neighbouring pools, and how they change through the seasons. It draws on ecology, the history of close observation (White, Thoreau) and the writer’s own shore notes.' });
projects.tagSource(mine.id, survey.id, 'about');
projects.link(survey.id, 'entry', entries['One parish, watched for decades']!.id, { origin: 'writer' });
projects.link(survey.id, 'entry', entries['The entangled bank']!.id, { origin: 'writer' });
projects.link(survey.id, 'own_entry', ownIdea, { origin: 'writer' });
projects.link(survey.id, 'entry', entries['Walden']!.id, { origin: 'garden', reason: 'Monthly visits to one place, like Thoreau’s record of the pond.', strength: 'related' });
projects.link(survey.id, 'quote', ids[3]!, { origin: 'garden', reason: 'The case for watching one small place closely.', strength: 'core' });

saveThemes({
  threads: [
    { id: 't1', title: 'Small causes, long time', intro: 'Worms, erosion and selection all work by tiny, repeated changes that add up over time far beyond a single life. The entries share the move from what can be seen in a day to what it does over ages.', entryIds: [entries['Earthworms and the making of soil']!.id, entries['Uniformitarianism']!.id, entries['Deep time']!.id, entries['Natural selection']!.id], ownEntryIds: [] },
    { id: 't2', title: 'Watching one place', intro: 'White’s parish, Thoreau’s pond and Darwin’s bank each find variety by staying put and looking again. The tide-pool idea brings the same method to the shore.', entryIds: [entries['One parish, watched for decades']!.id, entries['Walden']!.id, entries['The entangled bank']!.id], ownEntryIds: [ownIdea] },
  ],
});

/* ------------------------------------------------------------------ *
 * Local embeddings
 * ------------------------------------------------------------------ */

console.log('Computing local embeddings (the first run downloads a ~130 MB model)…');
await ensureEntryEmbeddings();
await embedAllQuotes();

console.log(`Seeded the garden: ${garden.listSections().length} sections, ${garden.listEntries().length} entries, ${quotes.quoteCount()} quotes, 1 margin source, 1 project.`);
