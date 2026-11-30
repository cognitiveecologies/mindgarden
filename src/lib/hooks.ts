import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from './api.ts';

const POLL = 2500;

/** The textbook; polls while any librarian job is running so progress and filed entries appear on their own. */
export function useGarden() {
  return useQuery({
    queryKey: ['garden'],
    queryFn: api.garden,
    refetchInterval: (q) => (q.state.data?.turns.some((t) => t.status === 'running') ? POLL : false),
  });
}
export const useMargins = () => useQuery({ queryKey: ['margins'], queryFn: api.margins });
export const useFeatured = () => useQuery({ queryKey: ['featured'], queryFn: api.featured });
export const useChronological = (enabled: boolean) => useQuery({ queryKey: ['views', 'chronological'], queryFn: api.chronological, enabled });
export const useThemes = (enabled: boolean) => useQuery({ queryKey: ['views', 'themes'], queryFn: api.themes, enabled });
export const useArchived = (enabled: boolean) => useQuery({ queryKey: ['garden', 'archived'], queryFn: api.archived, enabled });
export const useSettings = () => useQuery({ queryKey: ['settings'], queryFn: api.settings });
export const useHealth = () => useQuery({ queryKey: ['health'], queryFn: api.health, refetchInterval: 60_000 });

export function useImportJobs() {
  return useQuery({
    queryKey: ['imports'],
    queryFn: api.imports,
    refetchInterval: (q) => (q.state.data?.some((j) => j.status === 'running') ? POLL : false),
  });
}

/** Every project with its counts; polls while a job is running (links arrive in the background). */
/** Changes whenever a background job starts or finishes — so project queries refetch once more when one ends. */
function useJobsSignature(): { running: boolean; sig: string } {
  const { data: garden } = useGarden();
  const turns = garden?.turns ?? [];
  return { running: turns.some((t) => t.status === 'running'), sig: turns.slice(0, 8).map((t) => `${t.id.slice(0, 6)}${t.status[0]}`).join('') };
}
export function useProjects() {
  const { running, sig } = useJobsSignature();
  return useQuery({ queryKey: ['projects', 'list', sig], queryFn: api.projects, refetchInterval: running ? POLL : false, placeholderData: keepPreviousData });
}
export function useProjectBook(id: string | undefined) {
  const { running, sig } = useJobsSignature();
  return useQuery({ queryKey: ['projects', 'book', id, sig], queryFn: () => api.projectBook(id!), enabled: !!id, refetchInterval: running ? POLL : false, placeholderData: keepPreviousData });
}
export const useSourceTags = () => useQuery({ queryKey: ['projects', 'source-tags'], queryFn: api.sourceTags });

/** After anything that changes the textbook, margin, quotes, views or the project layer. */
export function useInvalidateGarden() {
  const qc = useQueryClient();
  return () => { for (const k of ['garden', 'margins', 'featured', 'views', 'quotes', 'projects', 'works', 'strands', 'commonplace', 'evidence-counts', 'entry-evidence']) void qc.invalidateQueries({ queryKey: [k] }); };
}
