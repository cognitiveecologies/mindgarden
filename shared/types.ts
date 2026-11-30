import type { HighlightRole, RoleSource, WorkKind } from './quoteReading.ts';
/** Types shared by the server and the browser (imported directly; no codegen). */

export type SourceKind = 'found' | 'mine' | 'quotes';

export interface Source {
  id: string; kind: SourceKind; title: string; origin: 'paste' | 'upload' | 'vault'; vaultPath: string | null; folder: string | null;
  writtenOn: string | null; createdAt: string; archivedAt: string | null; length: number;
}

export interface GardenSection { id: string; parentId: string | null; title: string; introMd: string; sortOrder: number; archivedAt: string | null }

/** `citekey` is set when the reference was found in the writer's Zotero library (matched by code, never by Claude); null = not confirmed. */
export interface GardenReference { text: string; author: string | null; title: string | null; year: string | null; citekey?: string | null }

export interface GardenEntry {
  id: string; sectionId: string; title: string; bodyMd: string; authors: string[]; concepts: string[]; references: GardenReference[]; turnIds: string[];
  /** The year the idea happened / was proposed (negative = BCE). */
  eraStart: number | null; eraEnd: number | null; eraLabel: string | null; timeless: boolean;
  sortOrder: number; createdAt: string; updatedAt: string; archivedAt: string | null;
}

export type TurnKind = 'paste' | 'reorganise' | 'condense' | 'date' | 'margin' | 'weave' | 'feature' | 'link';
export interface GardenTurn {
  id: string; kind: TurnKind; sourceId: string | null; sourceLabel: string | null; importId: string | null; status: 'running' | 'done' | 'error';
  progress: string | null; replyMd: string | null; error: string | null; createdAt: string; finishedAt: string | null;
}

export interface GardenChange {
  id: string; turnId: string | null; actor: 'writer' | 'claude'; op: 'create' | 'update' | 'move' | 'archive' | 'restore';
  entity: 'section' | 'entry'; entityId: string; summary: string; createdAt: string; undoneAt: string | null;
}

/** A piece of the writer's own writing placed beside the textbook. `text` is read live from the source — never stored here. */
export interface MarginNote {
  id: string; sourceId: string; sourceTitle: string; entryId: string | null; ownEntryId: string | null; sectionHintId: string | null;
  text: string; gist: string; stance: 'current' | 'earlier'; date: string;
}
export interface OwnEntry { id: string; sectionId: string | null; title: string; gist: string; createdAt: string; notes: MarginNote[] }

export interface Garden {
  sections: GardenSection[]; entries: GardenEntry[]; turns: GardenTurn[];
  words: number; budget: number;
  /** Whether a Zotero library is mirrored — only then does "not in your library" mean anything. */
  zoteroLoaded: boolean;
  /** The project layer: which (not dismissed) projects each entry belongs to. */
  projectsByEntry: Record<string, string[]>;
}

export interface Quote {
  id: string; text: string; author: string | null; work: string | null; locator: string | null; sourceId: string | null; createdAt: string;
  workId?: string | null;
  /** Kept for how it is written (`craft`) or for what it says (`idea`); `roleSource` says who decided. */
  role?: HighlightRole | null; roleSource?: RoleSource;
  techniques?: string[]; concepts?: string[];
  /** Claude's one-line account of what the passage does (craft highlights only). Always shown as Claude's. */
  gloss?: string | null;
  /** The Kindle highlight colour, if the export carries one. */
  color?: string | null;
  /** The writer's own note under the highlight — theirs, shown as theirs. */
  noteText?: string | null;
  workKind?: WorkKind | null;
}
export interface QuoteCandidate {
  text: string; author: string | null; work: string | null; locator: string | null;
  color?: string | null;
  /** The writer's own note under a highlight, with its exact character range in the source text it was read from. */
  note?: { text: string; start: number; end: number } | null;
  /** The work's category in the export (books / articles). */
  category?: string | null;
}
export interface QuoteParseResult { quotes: QuoteCandidate[]; dropped: number }

export interface ThemeThread { id: string; title: string; intro: string; entryIds: string[]; ownEntryIds: string[] }
export interface ThemesStructure { threads: ThemeThread[] }

export type ImportKindChoice = SourceKind | 'skip';
export interface ImportBatchView { id: string; ord: number; kind: SourceKind; label: string; step?: string | null; status: 'pending' | 'running' | 'done' | 'error' | 'interrupted'; turnId: string | null; note: string | null; fileCount: number }
export interface ImportJobView {
  id: string; label: string; status: 'running' | 'paused' | 'done' | 'error'; progress: string | null; totalSteps: number; doneSteps: number;
  createdAt: string; finishedAt: string | null; batches: ImportBatchView[];
}

export interface GardenSettings { interests: string; budget: number }

export interface ZoteroStatus { available: boolean; itemCount: number; lastSyncAt: string | null; error: string | null }
export interface GoogleStatus { configured: boolean; connected: boolean; email: string | null; lastExportAt: string | null; redirectUri: string }
export interface ThemeVersion { id: string; createdAt: string; threads: number; current: boolean }

export interface GardenSearchHit { entry: GardenEntry; sectionPath: string; score: number }

/* ---- Projects: a layer of links over the one textbook ---- */

export type ProjectStatus = 'active' | 'resting' | 'done';
export interface Project {
  id: string; title: string;
  /** The writer's own words about the project. */
  briefMd: string;
  /** The garden's summary of them "about" writing — labelled as the garden's wherever it is shown. */
  summaryMd: string;
  status: ProjectStatus; createdAt: string; updatedAt: string; archivedAt: string | null;
}
export interface ProjectSummary extends Project { entries: number; ownIdeas: number; notes: number; quotes: number; sources: number; suggested: number; words: number }

export type LinkTarget = 'entry' | 'own_entry' | 'margin' | 'quote';
export type LinkOrigin = 'writer' | 'source' | 'garden';
export type LinkStatus = 'suggested' | 'confirmed' | 'dismissed';
export interface ProjectLink {
  id: string; projectId: string; target: LinkTarget; targetId: string; origin: LinkOrigin; status: LinkStatus;
  reason: string | null; strength: 'core' | 'related' | null; turnId: string | null; createdAt: string;
}
export type ProjectRole = 'for' | 'about';
export interface ProjectTag { projectId: string; title: string; role: ProjectRole }
export interface TaggedSource extends Source { role: ProjectRole }

/** Everything a project's mini textbook shows. Entries are the textbook's own, filtered — never copies. */
export interface ProjectBook {
  project: Project;
  links: ProjectLink[];
  entryIds: string[];
  notes: MarginNote[];
  own: OwnEntry[];
  quotes: Quote[];
  sources: TaggedSource[];
}

export interface Work {
  id: string; title: string; author: string; category: string | null; kind: WorkKind | null; kindSource: 'claude' | 'writer' | null;
  genre: string | null; year: string | null; reason: string | null;
  counts: { total: number; craft: number; idea: number; unread: number; withNotes: number };
  distilledAt: string | null; entries: { id: string; title: string }[];
}
export interface AuthorNote { author: string; noteMd: string; quoteCount: number; createdAt: string }
export interface QuoteStrand { id: string; title: string; description: string; size: number; craft: number; idea: number; quotes: Quote[] }
export interface QuotePage { quotes: Quote[]; total: number }
export interface QuoteFilters { q?: string; author?: string; work?: string; workId?: string; kind?: WorkKind; role?: HighlightRole; technique?: string; strand?: string; color?: string; hasNote?: boolean; entryId?: string }
export interface CommonplaceGroup { technique: string; quotes: Quote[]; total: number }
