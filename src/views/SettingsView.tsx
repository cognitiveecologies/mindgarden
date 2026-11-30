import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
import { api } from '../lib/api.ts';
import { useGarden, useHealth, useInvalidateGarden, useSettings } from '../lib/hooks.ts';
import { PageShell } from '../components/PageShell.tsx';
import { MicButton } from '../components/MicButton.tsx';

export function SettingsView() {
  const { data: settings } = useSettings();
  const { data: garden } = useGarden();
  const { data: health } = useHealth();
  const invalidate = useInvalidateGarden();
  const [interests, setInterests] = useState('');
  const [budget, setBudget] = useState(120_000);
  const [msg, setMsg] = useState<string | null>(null);
  useEffect(() => { if (settings) { setInterests(settings.interests); setBudget(settings.budget); } }, [settings]);

  const run = async (label: string, fn: () => Promise<unknown>) => { setMsg(null); try { await fn(); invalidate(); setMsg(`${label} — started. Follow it on the Add page.`); } catch (e) { setMsg((e as Error).message); } };

  return (
    <PageShell wide>
      <h1 className="hero-title">Settings</h1>

      <div className="card alex-paste-box">
        <h3 style={{ margin: 0 }}>What you care about</h3>
        <p className="muted" style={{ margin: 0, fontSize: '0.86rem' }}>The librarian reads this to judge what is worth keeping in full and what to compress. A few sentences is plenty.</p>
        <textarea rows={5} value={interests} onChange={(e) => setInterests(e.target.value)} placeholder="e.g. how forests work; the history of science; how stories are built; learning a second language…" />
        <div className="row wrap">
          <label className="row muted" style={{ fontSize: '0.84rem' }}>Textbook size budget <input type="number" min={5000} step={5000} value={budget} onChange={(e) => setBudget(Number(e.target.value))} style={{ width: 110 }} /> words <span>(≈ {Math.round(budget / 300).toLocaleString('en-GB')} pages)</span></label>
          <MicButton value={interests} onChange={setInterests} />
          <button onClick={() => void api.saveSettings({ interests, budget }).then(() => { invalidate(); setMsg('Saved.'); }).catch((e: Error) => setMsg(e.message))}>Save</button>
        </div>
      </div>

      <div className="card alex-paste-box" style={{ marginTop: '1rem' }}>
        <h3 style={{ margin: 0 }}>Tend the garden</h3>
        <p className="muted" style={{ margin: 0, fontSize: '0.86rem' }}>{garden ? `${garden.entries.length} entries · ${garden.words.toLocaleString('en-GB')} words of ${garden.budget.toLocaleString('en-GB')}` : ''}</p>
        <div className="row wrap">
          <button className="ghost" onClick={() => void run('Reconsidering the structure', api.reorganise)}>Reorganise the structure</button>
          <button className="ghost" onClick={() => void run('Condensing', api.condense)}>Condense the textbook</button>
          <button className="ghost" onClick={() => void run('Weaving themes', api.weave)}>Re-weave themes</button>
          <button className="ghost" onClick={() => void run('Dating entries', api.dateUndated)}>Date the undated</button>
          <button className="ghost" onClick={() => void run('Choosing quotes', api.feature)}>Re-choose featured quotes</button>
          <a href="/api/export.md" download><button className="ghost">Export as markdown</button></a>
        </div>
        {msg && <p className="muted">{msg}</p>}
      </div>

      <ZoteroCard />
      <GoogleCard />

      <div className="card alex-paste-box" style={{ marginTop: '1rem' }}>
        <h3 style={{ margin: 0 }}>Claude</h3>
        <p className="muted" style={{ margin: 0, fontSize: '0.86rem' }}>
          {health?.claude.lastRunAt ? `Last run ${new Date(health.claude.lastRunAt).toLocaleString('en-GB')}: ${health.claude.lastResult}.` : 'Claude has not run yet.'} The garden uses your Claude subscription (never an API key), so this Mac needs to be signed in to Claude Code.
        </p>
      </div>
    </PageShell>
  );
}

function ZoteroCard() {
  const qc = useQueryClient();
  const { data } = useQuery({ queryKey: ['zotero'], queryFn: api.zoteroStatus });
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const sync = async () => {
    setBusy(true); setMsg(null);
    try { const r = await api.zoteroSync(); setMsg(`Mirrored ${r.itemCount.toLocaleString('en-GB')} items; ${r.verified} of ${r.checked} references in the textbook are in your library.`); void qc.invalidateQueries({ queryKey: ['zotero'] }); void qc.invalidateQueries({ queryKey: ['garden'] }); }
    catch (e) { setMsg((e as Error).message); } finally { setBusy(false); }
  };
  return (
    <div className="card alex-paste-box" style={{ marginTop: '1rem' }}>
      <h3 style={{ margin: 0 }}>Zotero</h3>
      <p className="muted" style={{ margin: 0, fontSize: '0.86rem' }}>
        {data?.available ? `${data.itemCount.toLocaleString('en-GB')} items mirrored${data.lastSyncAt ? `, last synced ${new Date(data.lastSyncAt).toLocaleString('en-GB')}` : ''}.` : 'Zotero is off: set ZOTERO_DIR in .env to your Zotero data folder to turn it on.'}
        {' '}Each source an entry cites is checked against it in code: “✓ in Zotero”, or “⚠ unverified” — which means <em>not in your library</em>, not necessarily false.
        {data?.error && <span className="arg-msg-error"> {data.error}</span>}
      </p>
      <div className="row"><button className="ghost" onClick={() => void sync()} disabled={busy || !data?.available}>{busy ? 'Syncing…' : 'Sync from Zotero'}</button></div>
      {msg && <p className="muted" style={{ margin: 0 }}>{msg}</p>}
    </div>
  );
}

function GoogleCard() {
  const qc = useQueryClient();
  const [params, setParams] = useSearchParams();
  const { data } = useQuery({ queryKey: ['google'], queryFn: api.googleStatus });
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const back = params.get('google');
  useEffect(() => { if (back) { setMsg(back === 'connected' ? 'Google connected.' : `Google didn’t connect (${back.replace('_', ' ')}).`); void qc.invalidateQueries({ queryKey: ['google'] }); setParams({}, { replace: true }); } }, [back, qc, setParams]);
  const exportNow = async () => {
    setBusy(true); setMsg(null);
    try { const r = await api.googleExport(); setMsg(r.exported ? `Exported — ${r.url}` : 'Nothing to export yet.'); void qc.invalidateQueries({ queryKey: ['google'] }); }
    catch (e) { setMsg((e as Error).message); } finally { setBusy(false); }
  };
  return (
    <div className="card alex-paste-box" style={{ marginTop: '1rem' }}>
      <h3 style={{ margin: 0 }}>Google Docs</h3>
      <p className="muted" style={{ margin: 0, fontSize: '0.86rem' }}>
        Lets you add a Google Doc by its link (Add page), and backs the whole textbook up to a fresh dated Google Doc every night (only if it has changed).
        {data?.lastExportAt && <> Last export {new Date(data.lastExportAt).toLocaleString('en-GB')}.</>}
      </p>
      {data && !data.configured && <p className="arg-msg-error" style={{ padding: 0 }}>Not set up yet: put GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET in <code>.env</code> (see <code>.env.example</code>) and add <code>{data.redirectUri}</code> as an authorized redirect URI on that OAuth client.</p>}
      <div className="row wrap">
        {data?.connected ? (
          <>
            <span className="muted">Connected as {data.email ?? 'your Google account'}.</span>
            <button className="ghost" onClick={() => void exportNow()} disabled={busy}>{busy ? 'Exporting…' : 'Export now'}</button>
            <button className="ghost" onClick={() => void api.googleDisconnect().then(() => qc.invalidateQueries({ queryKey: ['google'] }))}>Disconnect</button>
          </>
        ) : <a href="/api/google/auth"><button disabled={!data?.configured}>Connect Google</button></a>}
      </div>
      {msg && <p className="muted" style={{ margin: 0, wordBreak: 'break-all' }}>{msg}</p>}
    </div>
  );
}
