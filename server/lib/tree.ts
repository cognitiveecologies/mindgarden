/** A sort order that places something at `index` among `siblings` (already excluding it) — a midpoint, so no other row has to change. */
export function orderAt(siblings: { sortOrder: number }[], index: number | undefined): number {
  if (siblings.length === 0) return 1;
  const i = index === undefined ? siblings.length : Math.max(0, Math.min(index, siblings.length));
  if (i === 0) return siblings[0]!.sortOrder - 1;
  if (i === siblings.length) return siblings[siblings.length - 1]!.sortOrder + 1;
  return (siblings[i - 1]!.sortOrder + siblings[i]!.sortOrder) / 2;
}

/**
 * Whether making `newParentId` the parent of `nodeId` would put `nodeId`
 * above itself. Walks up from the would-be parent; reaching `nodeId` means a
 * loop. Pure: takes the parent links as a plain map.
 */
export function wouldCreateCycle(parentOf: Map<string, string | null>, nodeId: string, newParentId: string): boolean {
  let cursor: string | null | undefined = newParentId;
  const seen = new Set<string>();
  while (cursor) {
    if (cursor === nodeId) return true;
    if (seen.has(cursor)) return true; // already-corrupt chain: refuse rather than spin
    seen.add(cursor);
    cursor = parentOf.get(cursor);
  }
  return false;
}
