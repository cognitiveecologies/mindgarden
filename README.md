# Mind Garden

A living textbook of everything worth keeping. You paste or import what you read: AI answers, articles, book highlights, notes. A librarian agent condenses it into one textbook organised by domain, keeping who said what. Your own thinking sits beside it in a margin column, word for word and clearly marked as yours, and the quotations you keep go into a quote bank. It runs locally and stores everything in a SQLite file.

The repo ships with a small invented garden (natural history condensed from public-domain works) so every page has something on it.

## Features

- **The textbook**: entries filed by domain, each with its thinkers, concepts, references and the source it came from. Three views of the same entries: **Domains**, **Themes** (threads that cut across domains) and **Chronological** (by when the idea happened).
- **The margin**: your own writing placed beside the entries it responds to, read live from the source so it is always your exact words. Ideas of yours that no entry covers are kept as your own entries, beside the textbook but never inside it. Notes where you pasted chatbot replies are split so only your words reach the margin.
- **Quote bank**: highlights kept word for word, sorted by why you kept them: for the writing ("craft", tagged with techniques) or for the idea. Idea highlights are distilled into the textbook and linked back as evidence. You can browse by book, by strand (threads that run through everything you have highlighted), or by the writing you loved.
- **Projects**: a layer of links over the one textbook rather than separate piles. Tag material as being for a project, and the garden suggests other entries, ideas and quotes that bear on it, each with a reason, for you to keep or dismiss.
- **Add and import**: paste text, upload files (Markdown, text, .docx, PDF, captions), add a Google Doc by link, or import a whole folder, such as an Obsidian vault, a Readwise export or Kindle's `My Clippings.txt`. Imports run in batches you can pause and resume.
- **Tending**: reorganise the structure, condense the textbook to a word budget, re-weave the themes, date undated entries. Every change the librarian makes is logged and can be undone, and nothing is ever deleted outright.

## Screenshots

| | |
|---|---|
| ![The textbook, with the writer's own notes in the margin](docs/screenshots/garden.png) | ![The Themes view](docs/screenshots/themes.png) |
| ![The quote bank](docs/screenshots/quotes.png) | ![A project page](docs/screenshots/project.png) |

## How it works

- **One local database.** Express and Node's built-in `node:sqlite` (`data/mind-garden.db`) on the server, React and Vite in the browser. Data lives in `./data`, or wherever `MINDGARDEN_DATA` points.
- **Everything you give it is kept word for word.** Each paste, file or note is stored as a source and never deleted. Entries, margin notes and quotes all point back to one.
- **The librarian's limits are made of missing tools.** It is an AI agent whose only tools are narrow textbook operations. It has no delete tool. It is refused if a merge would shrink an entry by more than 40%, unless it is a deliberate condensing pass. References it reports are checked by code against your Zotero library (if set up), never taken on its word.
- **The model judges, code decides.** For margin placement, separating your words from pasted chatbot text, and reading highlights, the model only answers by number. The app keeps only answers that point at real pieces, and takes text from the source by character range, so nothing the model writes can pass as yours.
- **What you care about steers it.** A short description of your interests (on Settings) tells the librarian what to keep in full and what to compress.
- **Local embeddings.** Entries and quotes are embedded on your machine with `bge-small-en-v1.5` via transformers.js. The first time, it downloads a ~130 MB model into `data/models/`. This powers search by meaning, featured quotes and strands.

### Optional integrations

All of these are off until you set them in `.env`:

| Variable | What it adds |
|---|---|
| `ZOTERO_DIR` | Checks the references in entries against your Zotero library (read from a copy) |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | Adding a Google Doc by link, and a nightly backup of the textbook to a new Google Doc |
| `DEEPGRAM_API_KEY` | Voice dictation |
| `READWISE_DIR` | Used by `scripts/readwise_chunks.py` to import a large Readwise export in chunks that each fit in one AI usage window |

Readwise, Obsidian and Kindle imports need no credentials: you pick the exported files or folder on the Import page.

## Running it

Needs Node 24 or newer.

```bash
npm install
cp .env.example .env
npm run seed      # optional: the invented example garden
npm run dev       # http://localhost:7420
```

`npm start` builds the front end and serves everything from the API port (7428). The server listens on 127.0.0.1 only. There is no login, so set `HOST=0.0.0.0` only on a network you trust.

## AI features

The librarian runs through the Claude Agent SDK, which uses the Claude Code login on your machine. Install [Claude Code](https://docs.anthropic.com/en/docs/claude-code) and sign in, and the garden uses that subscription. The app deliberately keeps `ANTHROPIC_API_KEY` away from it, so nothing is billed per token. Reading, searching, browsing and editing by hand all work without it.

## Tests

```bash
npm run typecheck
npm test
```

The tests use an in-memory database and fake AI-model and embedding clients, so they need no network or login.

## License

MIT
