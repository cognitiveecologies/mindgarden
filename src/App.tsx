
import { NavLink, Route, Routes } from 'react-router-dom';
import { useHealth } from './lib/hooks.ts';
import { useTheme } from './lib/theme.ts';
import { GardenView } from './views/GardenView.tsx';
import { AddView } from './views/AddView.tsx';
import { ImportView } from './views/ImportView.tsx';
import { ProjectsView } from './views/ProjectsView.tsx';
import { ProjectView } from './views/ProjectView.tsx';
import { QuotesView } from './views/QuotesView.tsx';
import { SourcesView } from './views/SourcesView.tsx';
import { ArchiveView } from './views/ArchiveView.tsx';
import { SettingsView } from './views/SettingsView.tsx';

const link = ({ isActive }: { isActive: boolean }) => (isActive ? 'active' : '');

export function App() {
  const { data: health } = useHealth();
  const [theme, toggleTheme] = useTheme();
  const claude = health?.claude;

  return (
    <div className="app">
      <header className="topnav">
        <span className="brand">The Mind Garden</span>
        <nav>
          <NavLink to="/" end className={link}>Garden</NavLink>
          <NavLink to="/projects" className={link}>Projects</NavLink>
          <NavLink to="/add" className={link}>Add</NavLink>
          <NavLink to="/import" className={link}>Import</NavLink>
          <NavLink to="/quotes" className={link}>Quotes</NavLink>
          <NavLink to="/sources" className={link}>Sources</NavLink>
          <NavLink to="/archive" className={link}>Archive</NavLink>
          <NavLink to="/settings" className={link}>Settings</NavLink>
        </nav>
        <button className="ghost theme-toggle" onClick={toggleTheme} aria-label={theme === 'dark' ? 'Switch to light mode' : 'Switch to night mode'} title={theme === 'dark' ? 'Switch to light mode' : 'Switch to night mode'}>{theme === 'dark' ? '☀' : '☾'}</button>
        <NavLink to="/settings" className={`sync-pill ${claude ? (claude.ok === false ? 'err' : 'ok') : ''}`} title={claude?.lastResult ? `Claude's last run: ${claude.lastResult}` : 'Claude has not run yet'}>
          {claude ? (claude.ok === false ? 'Claude: needs attention' : claude.ok ? 'Claude ready' : 'Claude idle') : '…'}
        </NavLink>
      </header>
      <Routes>
        <Route path="/" element={<GardenView />} />
        <Route path="/projects" element={<ProjectsView />} />
        <Route path="/projects/:id" element={<ProjectView />} />
        <Route path="/add" element={<AddView />} />
        <Route path="/import" element={<ImportView />} />
        <Route path="/quotes" element={<QuotesView />} />
        <Route path="/sources" element={<SourcesView />} />
        <Route path="/archive" element={<ArchiveView />} />
        <Route path="/settings" element={<SettingsView />} />
      </Routes>
    </div>
  );
}
