/** "Classical Athens, 375 BCE" — an entry's era as a short line. Years are negative for BCE. */
export function eraText(e: { eraStart: number | null; eraEnd: number | null; eraLabel: string | null; timeless: boolean }): string {
  if (e.timeless) return 'timeless';
  const yr = (n: number) => (n < 0 ? `${-n} BCE` : `${n}`);
  const span = e.eraStart === null ? '' : e.eraEnd !== null && e.eraEnd !== e.eraStart ? `${yr(e.eraStart)}–${yr(e.eraEnd)}` : yr(e.eraStart);
  return [e.eraLabel, span].filter(Boolean).join(', ') || 'undated';
}
