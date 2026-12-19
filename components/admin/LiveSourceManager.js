'use client';
/**
 * LiveSourceManager — Admin → TV → Sources.
 *
 * Everything the owner can do to a feed: add, edit, sync, turn off, delete,
 * read the last sync result, and choose the DEFAULT — the source /live opens
 * with. Every source that is on is kept in sync, so a viewer who switches
 * source by hand gets it at once. Nothing falls over to another source by
 * itself.
 */
import { useCallback, useEffect, useState } from 'react';

const EMPTY_FORM = { label: '', url: '', type: 'm3u', order: 100, tamil: '', jio: false, note: '' };

function when(value) {
  if (!value) return 'never';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? 'never' : date.toLocaleString();
}

export default function LiveSourceManager() {
  const [sources, setSources] = useState([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState('');
  const [message, setMessage] = useState('');
  const [tone, setTone] = useState('warn'); // warn | ok
  const [results, setResults] = useState([]);
  const [editing, setEditing] = useState(null); // null | 'new' | source
  const [form, setForm] = useState(EMPTY_FORM);
  const [jioSource, setJioSource] = useState('');
  const [jioChannels, setJioChannels] = useState([]);
  const [jioChannel, setJioChannel] = useState('');
  const [jioCookie, setJioCookie] = useState('');
  const [jioKeys, setJioKeys] = useState('');
  const [jioMessage, setJioMessage] = useState('');


  const api = useCallback(async (path, options = {}) => {
    const res = await fetch(path, {
      cache: 'no-store',
      ...options,
      headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.ok === false) throw new Error(data.error || `HTTP ${res.status}`);
    return data;
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const data = await api('/api/live/admin/sources');
      setSources(data.sources || []);
    } catch (error) {
      setTone('warn');
      setMessage(error.message);
    } finally {
      setLoading(false);
    }
  }, [api]);

  useEffect(() => { load(); }, [load]);

  const run = async (key, fn) => {
    setBusy(key);
    setMessage('');
    try {
      await fn();
    } catch (error) {
      setTone('warn');
      setMessage(error.message);
    } finally {
      setBusy('');
    }
  };

  const say = (text) => { setTone('ok'); setMessage(text); };

  const sync = (sourceId) => run(sourceId || 'all', async () => {
    const data = await api('/api/live/admin/sync', { method: 'POST', body: JSON.stringify(sourceId ? { sourceId } : {}) });
    setResults(data.results || []);
    await load();
  });

  // The default: the source /live opens with. The others stay on.
  const makeDefault = (source) => run(source.sourceId, async () => {
    await api('/api/live/admin/sources', { method: 'PATCH', body: JSON.stringify({ sourceId: source.sourceId, isDefault: true }) });
    say(`Live TV now opens with “${source.label}”. Viewers can still switch source by hand.`);
    await load();
  });

  const toggle = (source) => run(source.sourceId, async () => {
    await api('/api/live/admin/sources', { method: 'PATCH', body: JSON.stringify({ sourceId: source.sourceId, enabled: !source.enabled }) });
    say(source.enabled
      ? `Turned “${source.label}” off. Its channels stay in the database.`
      : `Turned “${source.label}” on.`);
    await load();
  });

  const openNew = () => { setEditing('new'); setForm({ ...EMPTY_FORM, order: (sources.at(-1)?.order ?? 90) + 10 }); };
  const openEdit = (source) => {
    setEditing(source);
    setForm({
      label: source.label, url: source.url, type: source.type, order: source.order,
      tamil: source.tamil || '', jio: Boolean(source.jio), note: source.note || '',
    });
  };

  const save = (event) => {
    event.preventDefault();
    run('form', async () => {
      const adding = editing === 'new';
      const payload = adding ? { ...form } : { sourceId: editing.sourceId, ...form };
      await api('/api/live/admin/sources', { method: 'POST', body: JSON.stringify(payload) });
      setEditing(null);
      say(adding
        ? `Added “${form.label}”. It is on — press Sync to fill it.`
        : `Saved “${form.label}”.`);
      await load();
    });
  };

  const remove = (source) => {
    if (!window.confirm(`Delete “${source.label}” and its ${source.count || 0} channels? This cannot be undone.`)) return;
    run(source.sourceId, async () => {
      await api(`/api/live/admin/sources?sourceId=${encodeURIComponent(source.sourceId)}`, { method: 'DELETE' });
      await load();
    });
  };

  const seed = () => run('seed', async () => {
    const data = await api('/api/live/admin/sources', { method: 'POST', body: JSON.stringify({ action: 'seed' }) });
    say(data.added
      ? `Added ${data.added} default source${data.added === 1 ? '' : 's'}. Press Sync to fill them.`
      : 'Every default source is already there.');
    await load();
  });

  useEffect(() => {
    if (!jioSource) { setJioChannels([]); setJioChannel(''); return undefined; }
    let active = true;
    setJioChannel(''); setJioChannels([]); setJioCookie(''); setJioKeys(''); setJioMessage('');
    api(`/api/live/admin/jio-credentials?sourceId=${encodeURIComponent(jioSource)}`)
      .then((data) => { if (active) setJioChannels(data.channels || []); })
      .catch(() => { if (active) setJioMessage('Could not load the source channels.'); });
    return () => { active = false; };
  }, [api, jioSource]);

  const updateJio = (action) => run('jio', async () => {
    setJioMessage('');
    try {
      const data = await api('/api/live/admin/jio-credentials', {
        method: 'POST', body: JSON.stringify({ action, sourceId: jioSource, channelId: jioChannel, cookie: jioCookie, keys: jioKeys }),
      });
      setJioCookie(''); setJioKeys('');
      setJioMessage(`Updated ${data.updated} channel${data.updated === 1 ? '' : 's'}. ${data.expiresAt ? `Earliest known expiry: ${when(data.expiresAt)}.` : 'Expiry unknown.'} Playback has not been verified.`);
    } catch (error) { setJioMessage(error.message); }
  });

  const anyOn = sources.some((source) => source.enabled);

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2 rounded-2xl border border-white/10 bg-zinc-950 p-3">
        <button type="button" onClick={() => sync('')} disabled={Boolean(busy) || !anyOn} className="rounded-full bg-red-600 px-4 py-1.5 text-xs font-black text-white disabled:opacity-50">
          {busy === 'all' ? 'Syncing…' : '↻ Sync all sources'}
        </button>
        <button type="button" onClick={openNew} disabled={Boolean(busy)} className="rounded-full border border-white/10 px-4 py-1.5 text-xs font-bold">＋ Add source</button>
        <button type="button" onClick={seed} disabled={Boolean(busy)} className="rounded-full border border-white/10 px-4 py-1.5 text-xs font-bold">Restore defaults</button>
        <span className="ml-auto text-[11px] text-zinc-500">Every source that is on is kept in sync. /live opens with the default; viewers switch source by hand. Nothing falls back automatically.</span>
      </div>

      <section className="space-y-3 rounded-2xl border border-white/10 bg-zinc-950 p-4" aria-label="Jio credentials">
        <h3 className="text-sm font-black">Jio source</h3>
        <p className="text-xs text-zinc-400">Enabled feeds sync automatically while the app is in use. Use Sync now to update the channel list and its credentials. This depends on the feed and does not guarantee playback.</p>
        <label className="block text-xs text-zinc-300">Jio source
          <select value={jioSource} onChange={(event) => setJioSource(event.target.value)} className="mt-1 w-full rounded-xl border border-white/10 bg-black px-3 py-2">
            <option value="">Select source</option>
            {sources.filter((source) => source.jio).map((source) => <option key={source.sourceId} value={source.sourceId}>{source.label}{source.enabled ? '' : ' (off)'}</option>)}
          </select>
        </label>
        <button type="button" disabled={!jioSource || Boolean(busy)} onClick={() => sync(jioSource)} className="rounded-full bg-white px-3 py-2 text-xs font-bold text-black disabled:opacity-40">{busy === jioSource ? 'Syncing…' : 'Sync now'}</button>
        <details><summary className="cursor-pointer text-xs text-zinc-400">Advanced: refresh matching credentials or enter them manually</summary>
        <button type="button" disabled={!jioSource || Boolean(busy)} onClick={() => updateJio('refresh')} className="rounded-full border border-white/10 px-3 py-2 text-xs font-bold disabled:opacity-40">{busy === 'jio' ? 'Updating…' : 'Refresh from source'}</button>
        <div className="grid gap-2 md:grid-cols-2">
          <label className="text-xs text-zinc-300 md:col-span-2">Channel for manual update
            <select value={jioChannel} onChange={(event) => setJioChannel(event.target.value)} className="mt-1 w-full rounded-xl border border-white/10 bg-black px-3 py-2"><option value="">Select channel</option>{jioChannels.map((channel) => <option key={channel.channelId} value={channel.channelId}>{channel.name} ({channel.channelId})</option>)}</select>
          </label>
          <label className="text-xs text-zinc-300">Jio token / cookie (optional)
            <input type="password" autoComplete="off" value={jioCookie} onChange={(event) => setJioCookie(event.target.value)} className="mt-1 w-full rounded-xl border border-white/10 bg-black px-3 py-2" />
          </label>
          <label className="text-xs text-zinc-300">ClearKey pairs (optional; KID:KEY)
            <input type="password" autoComplete="off" value={jioKeys} onChange={(event) => setJioKeys(event.target.value)} className="mt-1 w-full rounded-xl border border-white/10 bg-black px-3 py-2" />
          </label>
        </div>
        <p className="text-xs text-amber-200">Only enter credentials for the selected rendition. A later source sync can replace manual values.</p>
        <button type="button" disabled={!jioChannel || (!jioCookie && !jioKeys) || Boolean(busy)} onClick={() => updateJio('manual')} className="rounded-full bg-red-600 px-3 py-2 text-xs font-bold disabled:opacity-40">Apply to selected channel</button>
        {jioMessage ? <p role="status" className="text-xs text-zinc-200">{jioMessage}</p> : null}</details>
      </section>

      {message ? (
        <p className={`rounded-xl border px-3 py-2 text-xs font-bold ${tone === 'ok' ? 'border-emerald-400/30 bg-emerald-400/10 text-emerald-200' : 'border-amber-400/30 bg-amber-400/10 text-amber-200'}`}>{message}</p>
      ) : null}
      {!loading && sources.length && !anyOn ? (
        <p className="rounded-xl border border-amber-400/30 bg-amber-400/10 px-3 py-2 text-xs font-bold text-amber-200">
          No source is on, so /live is empty. Press “Turn on” on the feed you want.
        </p>
      ) : null}
      {results.length ? (
        <div className="flex flex-wrap gap-2 text-xs">
          {results.map((result) => (
            <span key={result.sourceId || 'none'} className={`rounded-full px-2.5 py-1 ${result.ok ? 'bg-emerald-500/15 text-emerald-200' : 'bg-red-500/15 text-red-200'}`}>
              {result.sourceId || 'sources'}: {result.ok ? `${result.stored} channels${result.added ? ` (+${result.added} new)` : ''}${result.removed ? ` (−${result.removed} gone)` : ''}` : result.error}
            </span>
          ))}
        </div>
      ) : null}
      {loading ? <p className="p-4 text-xs text-zinc-400">Loading sources…</p> : null}

      {editing ? (
        <form onSubmit={save} className="space-y-3 rounded-2xl border border-red-500/30 bg-zinc-950 p-4">
          <h3 className="text-sm font-black">{editing === 'new' ? 'New live source' : `Edit “${form.label}”`}</h3>
          <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
            <label className="text-[11px] font-bold text-zinc-400">Label
              <input required value={form.label} onChange={(event) => setForm({ ...form, label: event.target.value })} className="mt-1 w-full rounded-xl border border-white/10 bg-black px-3 py-2 text-[13px] outline-none focus:border-red-500" />
            </label>
            <label className="text-[11px] font-bold text-zinc-400">Type
              <select value={form.type} onChange={(event) => setForm({ ...form, type: event.target.value })} className="mt-1 w-full rounded-xl border border-white/10 bg-black px-3 py-2 text-[13px] outline-none focus:border-red-500">
                <option value="m3u">M3U playlist</option>
                <option value="json">JSON feed</option>
              </select>
            </label>
            <label className="text-[11px] font-bold text-zinc-400 md:col-span-2">Feed URL
              <input required value={form.url} onChange={(event) => setForm({ ...form, url: event.target.value })} placeholder="https://…/playlist.m3u" className="mt-1 w-full rounded-xl border border-white/10 bg-black px-3 py-2 text-[13px] outline-none focus:border-red-500" />
            </label>
            <label className="text-[11px] font-bold text-zinc-400">Tamil handling
              <select value={form.tamil} onChange={(event) => setForm({ ...form, tamil: event.target.value })} className="mt-1 w-full rounded-xl border border-white/10 bg-black px-3 py-2 text-[13px] outline-none focus:border-red-500">
                <option value="">Detect by name / group / language</option>
                <option value="hint">Every channel in this feed is Tamil</option>
                <option value="filter">Keep only the Tamil channels</option>
              </select>
            </label>
            <label className="text-[11px] font-bold text-zinc-400">List order
              <input type="number" value={form.order} onChange={(event) => setForm({ ...form, order: Number(event.target.value) })} className="mt-1 w-full rounded-xl border border-white/10 bg-black px-3 py-2 text-[13px] outline-none focus:border-red-500" />
            </label>
            <label className="text-[11px] font-bold text-zinc-400 md:col-span-2">Note (shown in the list)
              <input value={form.note} onChange={(event) => setForm({ ...form, note: event.target.value })} placeholder="What this feed is, and anything to know before using it" className="mt-1 w-full rounded-xl border border-white/10 bg-black px-3 py-2 text-[13px] outline-none focus:border-red-500" />
            </label>
          </div>
          <div className="flex flex-wrap gap-4 text-[12px] font-bold text-zinc-300">
            <label className="flex items-center gap-2"><input type="checkbox" checked={form.jio} onChange={(event) => setForm({ ...form, jio: event.target.checked })} className="accent-red-600" /> JioTV feed (its rows carry a Jio token and ClearKey keys)</label>
          </div>
          <p className="text-[11px] text-zinc-500">A new source is added switched on. Press “Make default” on its row if /live should open with it.</p>
          <div className="flex gap-2">
            <button type="submit" disabled={busy === 'form'} className="rounded-full bg-red-600 px-5 py-2 text-xs font-black text-white disabled:opacity-50">{editing === 'new' ? 'Add source' : 'Save changes'}</button>
            <button type="button" onClick={() => setEditing(null)} className="rounded-full border border-white/10 px-4 py-2 text-xs">Cancel</button>
          </div>
        </form>
      ) : null}

      <div className="space-y-2">
        {sources.map((source, index) => (
          <div key={source.sourceId} className={`rounded-2xl border p-3.5 ${source.isDefault ? 'border-emerald-500/40 bg-emerald-500/[0.06]' : 'border-white/10 bg-white/[0.04]'}`}>
            <div className="flex flex-wrap items-start gap-2.5">
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <b className="text-sm">{source.label}</b>
                  <span className="rounded-full border border-white/10 px-2 py-0.5 text-[10px] font-bold text-zinc-400">{source.type} · #{index + 1}</span>
                  {source.isDefault ? <span className="rounded-full bg-emerald-500/20 px-2 py-0.5 text-[10px] font-black text-emerald-200">DEFAULT</span> : null}
                  <span className={`rounded-full px-2 py-0.5 text-[10px] font-black ${source.enabled ? 'bg-white/10 text-zinc-200' : 'bg-zinc-700 text-zinc-300'}`}>{source.enabled ? 'ON' : 'OFF'}</span>
                  {source.jio ? <span className="rounded-full bg-white/10 px-2 py-0.5 text-[10px] font-bold text-zinc-300">JioTV feed</span> : null}
                  {source.tamil ? <span className="rounded-full bg-white/10 px-2 py-0.5 text-[10px] font-bold text-zinc-300">{source.tamil === 'hint' ? 'all Tamil' : 'Tamil only'}</span> : null}
                </div>
                <p className="mt-1 break-all text-[11.5px] text-zinc-400">{source.url}</p>
                {source.note ? <p className="mt-1 text-[11.5px] text-zinc-300">{source.note}</p> : null}
                <p className="mt-1 text-[11px] text-zinc-500">{source.count || 0} channels · last synced {when(source.lastSyncAt)}</p>
                {source.lastError ? <p className="mt-1 text-[11px] font-bold text-red-300">{source.lastError}</p> : null}
              </div>
            </div>
            <div className="mt-3 flex flex-wrap gap-1.5">
              <button type="button" onClick={() => sync(source.sourceId)} disabled={Boolean(busy)} className="rounded-full bg-white px-3 py-1 text-[11px] font-bold text-black disabled:opacity-40">Sync</button>
              {source.isDefault ? (
                <span className="rounded-full border border-emerald-500/40 px-3 py-1 text-[11px] font-bold text-emerald-200">/live opens with this</span>
              ) : (
                <button type="button" onClick={() => makeDefault(source)} disabled={Boolean(busy)} className="rounded-full bg-red-600 px-3 py-1 text-[11px] font-black text-white disabled:opacity-40">Make default</button>
              )}
              <button type="button" onClick={() => toggle(source)} disabled={Boolean(busy) || source.isDefault} title={source.isDefault ? 'The default source cannot be turned off' : ''} className="rounded-full border border-white/10 px-3 py-1 text-[11px] disabled:opacity-40">
                {source.enabled ? 'Turn off' : 'Turn on'}
              </button>
              <button type="button" onClick={() => openEdit(source)} disabled={Boolean(busy)} className="rounded-full border border-white/10 px-3 py-1 text-[11px]">Edit</button>
              <button type="button" onClick={() => remove(source)} disabled={Boolean(busy)} className="rounded-full border border-red-500/40 px-3 py-1 text-[11px] text-red-200">Delete</button>
            </div>
          </div>
        ))}
        {!loading && !sources.length ? <p className="p-4 text-xs text-zinc-400">No sources yet. Press “Restore defaults” or add your own.</p> : null}
      </div>
    </div>
  );
}
