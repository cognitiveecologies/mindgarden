// Thin fetch wrapper. Every server call routes through here.
import type { WorkKind } from '../../shared/quoteReading.ts';
import type {
  Garden, GardenSection, GardenEntry, GardenTurn, GardenChange, GardenSearchHit, MarginNote, OwnEntry, Quote, QuoteParseResult, QuoteCandidate,
  Source, SourceKind, ThemesStructure, ImportJobView, GardenSettings, ImportKindChoice, ZoteroStatus, Work, AuthorNote, QuoteStrand, QuotePage, QuoteFilters, CommonplaceGroup, GoogleStatus, ThemeVersion,
  Project, ProjectSummary, ProjectBook, ProjectLink, ProjectRole, ProjectStatus, ProjectTag, LinkTarget,
} from '../../shared/types.ts';

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`/api${path}`, { headers: { 'content-type': 'application/json' }, ...init });
  if (!response.ok) {
    const detail = await response.json().catch(() => ({ error: response.statusText }));
    throw new Error((detail as { error?: string }).error ?? `Request failed (${response.status})`);
  }
  if (response.status === 204) return undefined as T;
  return response.json() as Promise<T>;
}
const get = <T>(path: string) => request<T>(path);
const post = <T>(path: string, body?: unknown) => request<T>(path, { method: 'POST', body: body !== undefined ? JSON.stringify(body) : undefined });
const patch = <T>(path: string, body: unknown) => request<T>(path, { method: 'PATCH', body: JSON.stringify(body) });
const put = <T>(path: string, body: unknown) => request<T>(path, { method: 'PUT', body: JSON.stringify(body) });

async function upload<T>(path: string, file: File): Promise<T> {
  const response = await fetch(`/api${path}`, { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: file });
  if (!response.ok) {
    const detail = await response.json().catch(() => ({ error: response.statusText }));
    throw new Error((detail as { error?: string }).error ?? `Upload failed (${response.status})`);
  }
  return response.json() as Promise<T>;
}

export interface Period { key: string; title: string; entryIds: string[] }
export interface IngestResult { status: 'added' | 'duplicate' | 'skipped'; reason?: string }
export interface WorkGroup { author: string | null; work: string | null; count: number }
export type AddKind = 'found' | 'mine';
/** Which projects something being added is for (or, for their own writing, about). */
export interface ProjectChoice { projectIds: string[]; role: ProjectRole }
const projectQs = (c?: ProjectChoice) => (c && c.projectIds.length ? `&projects=${c.projectIds.join(',')}&role=${c.role}` : '');

export const api = {
  health: () => get<{ claude: { ok: boolean | null; lastRunAt: string | null; lastResult: string | null }; dictationConfigured: boolean }>('/health'),
  dictationToken: () => post<{ token: string; expiresIn: number }>('/dictation/token'),

  garden: () => get<Garden>('/garden'),
  archived: () => get<{ sections: GardenSection[]; entries: GardenEntry[] }>('/garden/archived'),
  margins: () => get<{ notes: MarginNote[]; own: OwnEntry[] }>('/margins'),
  featured: () => get<Record<string, Quote[]>>('/featured'),
  chronological: () => get<Period[]>('/views/chronological'),
  themes: () => get<{ structure: ThemesStructure; createdAt: string } | null>('/views/themes'),

  paste: (text: string, label: string | null, kind: AddKind, writtenOn: string | null, projects?: ProjectChoice) => post<GardenTurn>('/pastes', { text, label, kind, writtenOn, ...projects }),
  uploadFile: (file: File, kind: AddKind, writtenOn: string | null, projects?: ProjectChoice) =>
    upload<GardenTurn>(`/pastes/upload?filename=${encodeURIComponent(file.name)}&kind=${kind}${writtenOn ? `&writtenOn=${writtenOn}` : ''}${projectQs(projects)}`, file),
  pasteGoogle: (link: string, kind: AddKind, writtenOn: string | null, projects?: ProjectChoice) => post<GardenTurn>('/pastes/google', { link, kind, writtenOn, ...projects }),
  googleStatus: () => get<GoogleStatus>('/google/status'),
  googleDisconnect: () => post<void>('/google/disconnect'),
  googleExport: () => post<{ exported: boolean; url: string | null }>('/google/export-now'),
  themeVersions: () => get<ThemeVersion[]>('/views/themes/versions'),
  restoreThemes: (id: string) => post<void>(`/views/themes/${id}/restore`),
  reorganise: () => post<GardenTurn>('/reorganise'),
  condense: () => post<GardenTurn>('/condense'),
  weave: () => post<GardenTurn>('/weave'),
  dateUndated: () => post<GardenTurn>('/date'),
  feature: () => post<GardenTurn>('/feature'),
  turn: (id: string) => get<{ turn: GardenTurn; changes: GardenChange[] }>(`/turns/${id}`),
  turnSources: (id: string) => get<Source[]>(`/turns/${id}/sources`),
  undo: (id: string) => post<unknown>(`/turns/${id}/undo`),

  createSection: (parentId: string | null, title: string) => post<GardenSection>('/sections', { parentId, title }),
  updateSection: (id: string, patchBody: { title?: string; introMd?: string }) => patch<GardenSection>(`/sections/${id}`, patchBody),
  moveSection: (id: string, parentId: string | null) => post<GardenSection>(`/sections/${id}/move`, { parentId }),
  archiveSection: (id: string) => post<void>(`/sections/${id}/archive`),
  restoreSection: (id: string) => post<void>(`/sections/${id}/restore`),
  updateEntry: (id: string, body: { title?: string; bodyMd?: string; authors?: string[]; concepts?: string[]; era?: { start?: number | null; end?: number | null; label?: string | null; timeless?: boolean } }) => patch<GardenEntry>(`/entries/${id}`, body),
  moveEntry: (id: string, sectionId: string) => post<GardenEntry>(`/entries/${id}/move`, { sectionId }),
  archiveEntry: (id: string) => post<void>(`/entries/${id}/archive`),
  restoreEntry: (id: string) => post<void>(`/entries/${id}/restore`),
  search: (q: string) => get<GardenSearchHit[]>(`/search?q=${encodeURIComponent(q)}`),

  archiveMargin: (id: string) => post<void>(`/margins/${id}/archive`),
  moveMargin: (id: string, entryId: string | null) => post<void>(`/margins/${id}/move`, { entryId }),

  zoteroStatus: () => get<ZoteroStatus>('/zotero/status'),
  zoteroSync: () => post<{ itemCount: number; checked: number; verified: number }>('/zotero/sync'),

  settings: () => get<GardenSettings>('/settings'),
  saveSettings: (s: Partial<GardenSettings>) => put<GardenSettings>('/settings', s),

  sources: (kind?: SourceKind, q?: string) => get<Source[]>(`/sources?${new URLSearchParams({ ...(kind ? { kind } : {}), ...(q ? { q } : {}) })}`),
  source: (id: string) => get<{ source: Source; text: string }>(`/sources/${id}`),

  quotes: (opts: QuoteFilters & { offset?: number; limit?: number } = {}) =>
    get<QuotePage>(`/quotes?${new URLSearchParams(Object.entries(opts).filter(([, v]) => v !== undefined && v !== '' && v !== false).map(([k, v]) => [k, v === true ? '1' : String(v)]))}`),
  works: () => get<Work[]>('/works'),
  commonplace: (author?: string) => get<{ groups: CommonplaceGroup[]; notes: AuthorNote[] }>(`/commonplace${author ? `?author=${encodeURIComponent(author)}` : ''}`),
  strands: () => get<QuoteStrand[]>('/strands'),
  evidenceCounts: () => get<Record<string, number>>('/evidence'),
  entryEvidence: (entryId: string) => get<Quote[]>(`/entries/${entryId}/evidence`),
  setQuoteRole: (id: string, role: 'craft' | 'idea') => post<void>(`/quotes/${id}/role`, { role }),
  setWorkKind: (id: string, kind: WorkKind) => post<{ job: ImportJobView | null; queued: boolean }>(`/works/${id}/kind`, { kind }),
  readHighlights: () => post<ImportJobView>('/quotes/read'),
  quoteWorks: () => get<WorkGroup[]>('/quotes/works'),
  parseQuotes: (text: string) => post<QuoteParseResult>('/quotes/parse', { text }),
  saveQuotes: (quotes: QuoteCandidate[], projectIds: string[] = []) => post<{ added: number; duplicates: number }>('/quotes/bulk', { quotes, projectIds }),
  archiveQuote: (id: string) => post<void>(`/quotes/${id}/archive`),

  imports: () => get<ImportJobView[]>('/import'),
  importJob: (id: string) => get<ImportJobView>(`/import/${id}`),
  createImport: (label: string) => post<{ id: string }>('/import', { label }),
  importFile: async (id: string, f: { file: File; path: string; folder: string; kind: Exclude<ImportKindChoice, 'skip'>; projectId?: string | null }): Promise<IngestResult> => {
    const qs = new URLSearchParams({ path: f.path, folder: f.folder, kind: f.kind, lastModified: String(f.file.lastModified), ...(f.projectId ? { projects: f.projectId } : {}) });
    return upload<IngestResult>(`/import/${id}/file?${qs}`, f.file);
  },
  runImport: (id: string) => post<ImportJobView>(`/import/${id}/run`),
  pauseImport: (id: string) => post<ImportJobView>(`/import/${id}/pause`),
  resumeImport: (id: string, retryFailed = false) => post<ImportJobView>(`/import/${id}/resume`, { retryFailed }),

  projects: () => get<ProjectSummary[]>('/projects'),
  createProject: (title: string, briefMd: string) => post<{ project: Project; backRead: GardenTurn | null }>('/projects', { title, briefMd }),
  projectBook: (id: string) => get<ProjectBook>(`/projects/${id}/book`),
  updateProject: (id: string, body: { title?: string; briefMd?: string; status?: ProjectStatus }) => patch<Project>(`/projects/${id}`, body),
  archiveProject: (id: string) => post<void>(`/projects/${id}/archive`),
  restoreProject: (id: string) => post<void>(`/projects/${id}/restore`),
  archivedProjects: () => get<Project[]>('/projects/archived'),
  backRead: (id: string) => post<GardenTurn>(`/projects/${id}/backread`),
  summariseProject: (id: string) => post<GardenTurn>(`/projects/${id}/summarise`),
  linkToProject: (projectId: string, target: LinkTarget, targetId: string) => post<void>(`/projects/${projectId}/links`, { target, targetId }),
  keepLink: (id: string) => post<ProjectLink>(`/project-links/${id}/keep`),
  dismissLink: (id: string) => post<ProjectLink>(`/project-links/${id}/dismiss`),
  sourceTags: () => get<Record<string, ProjectTag[]>>('/source-tags'),
  tagSource: (sourceId: string, projectId: string, on: boolean, role: ProjectRole = 'for') => post<{ linked: number }>(`/sources/${sourceId}/projects`, { projectId, on, role }),
};
