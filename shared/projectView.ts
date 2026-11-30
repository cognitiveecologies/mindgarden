import type { GardenSection } from './types.ts';

/**
 * A project's mini textbook keeps the textbook's own shape: only the sections that hold one of its entries, plus
 * every ancestor of those (so a heading still shows where it sits), in the textbook's own order. Pure — used by the
 * project page and the project export alike.
 */
export function projectSubtree<S extends Pick<GardenSection, 'id' | 'parentId'>>(sections: S[], entries: { sectionId: string }[]): S[] {
  const byId = new Map(sections.map((s) => [s.id, s]));
  const keep = new Set<string>();
  for (const e of entries) {
    for (let cur = byId.get(e.sectionId), guard = 0; cur && !keep.has(cur.id) && guard < 50; cur = cur.parentId ? byId.get(cur.parentId) : undefined, guard += 1) keep.add(cur.id);
  }
  return sections.filter((s) => keep.has(s.id));
}
