import { useSyncExternalStore } from 'react';

/**
 * Night ("Understory", the default) or day ("Field light"). The choice is kept
 * in localStorage and applied as `data-theme` on <html> — index.html does the
 * same before first paint so a reload never flashes the wrong theme.
 */
export type Theme = 'dark' | 'light';
const KEY = 'mindgarden.theme';
const listeners = new Set<() => void>();

export function currentTheme(): Theme {
  return document.documentElement.dataset.theme === 'light' ? 'light' : 'dark';
}

export function setTheme(theme: Theme): void {
  document.documentElement.dataset.theme = theme;
  try { localStorage.setItem(KEY, theme); } catch { /* private mode: the choice just won't persist */ }
  const meta = document.querySelector('meta[name="theme-color"]');
  meta?.setAttribute('content', theme === 'light' ? '#f2efe6' : '#0e1512');
  listeners.forEach((l) => l());
}

export function useTheme(): [Theme, () => void] {
  const theme = useSyncExternalStore((cb) => { listeners.add(cb); return () => listeners.delete(cb); }, currentTheme);
  return [theme, () => setTheme(theme === 'dark' ? 'light' : 'dark')];
}
