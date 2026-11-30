import type { ReactNode } from 'react';

/**
 * Every page shares this shell. `focus` marks while-typing views. `wide` gives
 * the content column room for a side panel instead of the usual reading-width
 * column. `full` drops the width cap — for the Draft page's three panes.
 *
 * Images no longer sit behind pages: they live only as the collage on a
 * chapter's Overview tab. (`facetId` and `noBackdrop` are still accepted so
 * existing callers compile; neither does anything now.)
 */
export function PageShell({
  focus, wide, full, children,
}: { facetId?: string | null; focus?: boolean; wide?: boolean; full?: boolean; noBackdrop?: boolean; children: ReactNode }) {
  return (
    <div className={`page${focus ? ' focus' : ''}`}>
      <div className={`content${wide ? ' wide' : ''}${full ? ' full' : ''}`}>{children}</div>
    </div>
  );
}
