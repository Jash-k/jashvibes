'use client';
/**
 * LiveChannelManager — Admin → TV → Channels.
 *
 * Search the stored channels (English or Tamil name), edit the few fields
 * that matter for playback, hide or delete a channel, pin one to the homepage
 * banner, and add a channel by hand. There is no catalogue mapping, ordering
 * or health view here on purpose.
 *
 * The list opens on the source /live is wired to, because that is what
 * viewers see; the source filter still reaches every other source's rows.
 */
import { useCallback, useEffect, useState } from 'react';
import { LIVE_CATEGORIES } from '@/lib/live/categories';

const PAGE_SIZE = 50;
const EMPTY_MANUAL = { name: '', altName: '', url: '', logo: '', category: '', tamil: true, keys: '', cookie: '', userAgent: '', referer: '', forceProxy: false };

function rowToForm(row) {
  return {
    name: row.name || '',
    altName: row.altName || '',
    url: row.url || '',
    logo: row.logo || '',
    category: row.category || 'other',
    tamil: Boolean(row.tamil),
    keys: (row.keys || []).join(', '),
    cookie: row.cookie || '',
    userAgent: row.userAgent || '',
    referer: row.referer || '',
    forceProxy: Boolean(row.forceProxy),
  };
}

export default function LiveChannelManager() {
  const [rows, setRows] = useState([]);
  const [sources, setSources] = useState([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [query, setQuery] = useState('');
  const [source, setSource] = useState('');
  const [sourcePicked, setSourcePicked] = useState(false); // true once the owner chose a filter
  const [category, setCategory] = useState('');
  const [scope, setScope] = useState('all');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState('');
  const [message, setMessage] = useState('');
  const [tone, setTone] = useState('warn'); // warn | ok
  const [editingId, setEditingId] = useState('');
  const [form, setForm] = useState(null);
  const [adding, setAdding] = useState(false);
  const [manual, setManual] = useState(EMPTY_MANUAL);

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
      const params = new URLSearchParams({ page: String(page), pageSize: String(PAGE_SIZE), scope });
      if (query.trim()) params.set('q', query.trim());
      if (source) params.set('source', source);
      if (category) params.set('category', category);
      const data = await api(`/api/live/admin/channels?${params.toString()}`);
      setRows(data.channels || []);
      setTotal(data.total || 0);
      setSources(data.sources || []);
      // Until the owner picks a filter, show the source /live opens with.
      if (!sourcePicked && data.defaultSource && source !== data.defaultSource) setSource(data.defaultSource);
    } catch (error) {
      setTone('warn');
      setMessage(error.message);
    } finally {
      setLoading(false);
    }
  }, [api, page, scope, query, source, sourcePicked, category]);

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

  // Hiding or deleting takes the row out of the "Visible" list, so say what
  // happened instead of letting it vanish without a word.
  const DONE = {
    hide: 'Channel hidden. It is listed under “Hidden”.',
    unhide: 'Channel is visible again.',
    hero: 'Pinned to the homepage banner.',
    unhero: 'Homepage banner cleared.',
    edit: 'Saved.',
  };

  const act = (row, action, fields = {}) => run(row.channelId, async () => {
    await api('/api/live/admin/channels', { method: 'PATCH', body: JSON.stringify({ ids: [row.channelId], action, ...fields }) });
    if (action === 'edit') setEditingId('');
    if (DONE[action]) {
      setTone('ok');
      setMessage(DONE[action]);
    }
    await load();
  });

  const saveEdit = (row) => act(row, 'edit', {
    name: form.name,
    altName: form.altName,
    url: form.url,
    logo: form.logo,
    category: form.category,
    tamil: form.tamil,
    keys: form.keys,
    cookie: form.cookie,
    userAgent: form.userAgent,
    referer: form.referer,
    forceProxy: form.forceProxy,
  });

  const remove = (row) => {
    if (!window.confirm(`Delete “${row.name}” (${row.sourceId})? A later sync brings it back if its feed still lists it.`)) return;
    run(row.channelId, async () => {
      await api(`/api/live/admin/channels?channelId=${encodeURIComponent(row.channelId)}`, { method: 'DELETE' });
      await load();
    });
  };

  const addManual = (event) => {
    event.preventDefault();
    run('manual', async () => {
      await api('/api/live/admin/channels', { method: 'POST', body: JSON.stringify(manual) });
      const name = manual.name.trim();
      setManual(EMPTY_MANUAL);
      setAdding(false);
      // A hand-added channel belongs to no feed, so it is not in the active
      // source's list; and the list is sorted by name, so it would land on
      // some later page. Show it straight away instead.
      setSourcePicked(true);
      setSource('manual');
      setPage(1);
      setQuery(name);
      setTone('ok');
      setMessage(`Added “${name}”. Showing hand-added channels.`);
      await load();
    });
  };

  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const sourceById = new Map(sources.map((entry) => [entry.id, entry]));
  const field = 'mt-1 w-full rounded-xl border border-white/10 bg-black px-3 py-2 text-[13px] outline-none focus:border-red-500';

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2 rounded-2xl border border-white/10 bg-zinc-950 p-3">
        <input value={query} onChange={(event) => { setPage(1); setQuery(event.target.value); }} placeholder="Search name, Tamil name or URL…" className="min-w-[220px] flex-1 rounded-full border border-white/10 bg-black px-3.5 py-1.5 text-[12.5px] outline-none focus:border-red-500" />
        <select value={source} onChange={(event) => { setSourcePicked(true); setPage(1); setSource(event.target.value); }} aria-label="Source" className="rounded-full border border-white/10 bg-black px-3 py-1.5 text-[12px]">
          <option value="">All sources</option>
          {sources.map((entry) => <option key={entry.id} value={entry.id}>{entry.label}{entry.id !== 'manual' && !entry.enabled ? ' · off' : ''}</option>)}
        </select>
        <select value={category} onChange={(event) => { setPage(1); setCategory(event.target.value); }} aria-label="Category" className="rounded-full border border-white/10 bg-black px-3 py-1.5 text-[12px]">
          <option value="">All categories</option>
          {LIVE_CATEGORIES.map((entry) => <option key={entry.id} value={entry.id}>{entry.icon} {entry.name}</option>)}
        </select>
        <select value={scope} onChange={(event) => { setPage(1); setScope(event.target.value); }} aria-label="Scope" className="rounded-full border border-white/10 bg-black px-3 py-1.5 text-[12px]">
          <option value="all">Visible</option>
          <option value="tamil">Tamil only</option>
          <option value="hidden">Hidden</option>
        </select>
        <button type="button" onClick={() => setAdding((value) => !value)} className="rounded-full border border-white/10 px-4 py-1.5 text-xs font-bold">＋ Add channel</button>
      </div>

      {message ? (
        <p className={`rounded-xl border px-3 py-2 text-xs font-bold ${tone === 'ok' ? 'border-emerald-400/30 bg-emerald-400/10 text-emerald-200' : 'border-amber-400/30 bg-amber-400/10 text-amber-200'}`}>{message}</p>
      ) : null}

      {adding ? (
        <form onSubmit={addManual} className="space-y-3 rounded-2xl border border-red-500/30 bg-zinc-950 p-4">
          <h3 className="text-sm font-black">Add a channel by hand</h3>
          <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
            <label className="text-[11px] font-bold text-zinc-400">Name<input required value={manual.name} onChange={(event) => setManual({ ...manual, name: event.target.value })} className={field} /></label>
            <label className="text-[11px] font-bold text-zinc-400">Tamil name (optional)<input value={manual.altName} onChange={(event) => setManual({ ...manual, altName: event.target.value })} className={field} /></label>
            <label className="text-[11px] font-bold text-zinc-400 md:col-span-2">Stream URL<input required value={manual.url} onChange={(event) => setManual({ ...manual, url: event.target.value })} placeholder="https://…/index.m3u8" className={field} /></label>
            <label className="text-[11px] font-bold text-zinc-400">Logo URL<input value={manual.logo} onChange={(event) => setManual({ ...manual, logo: event.target.value })} className={field} /></label>
            <label className="text-[11px] font-bold text-zinc-400">Category
              <select value={manual.category} onChange={(event) => setManual({ ...manual, category: event.target.value })} className={field}>
                <option value="">Detect</option>
                {LIVE_CATEGORIES.map((entry) => <option key={entry.id} value={entry.id}>{entry.icon} {entry.name}</option>)}
              </select>
            </label>
            <label className="text-[11px] font-bold text-zinc-400 md:col-span-2">ClearKey pairs (kid:key, comma separated)<input value={manual.keys} onChange={(event) => setManual({ ...manual, keys: event.target.value })} className={field} /></label>
            <label className="text-[11px] font-bold text-zinc-400">Cookie<input value={manual.cookie} onChange={(event) => setManual({ ...manual, cookie: event.target.value })} className={field} /></label>
            <label className="text-[11px] font-bold text-zinc-400">Referer<input value={manual.referer} onChange={(event) => setManual({ ...manual, referer: event.target.value })} className={field} /></label>
            <label className="text-[11px] font-bold text-zinc-400 md:col-span-2">User-Agent<input value={manual.userAgent} onChange={(event) => setManual({ ...manual, userAgent: event.target.value })} className={field} /></label>
          </div>
          <div className="flex flex-wrap gap-4 text-[12px] font-bold text-zinc-300">
            <label className="flex items-center gap-2"><input type="checkbox" checked={manual.tamil} onChange={(event) => setManual({ ...manual, tamil: event.target.checked })} className="accent-red-600" /> Tamil channel</label>
            <label className="flex items-center gap-2"><input type="checkbox" checked={manual.forceProxy} onChange={(event) => setManual({ ...manual, forceProxy: event.target.checked })} className="accent-red-600" /> Always play through the server relay</label>
          </div>
          <div className="flex gap-2">
            <button type="submit" disabled={busy === 'manual'} className="rounded-full bg-red-600 px-5 py-2 text-xs font-black text-white disabled:opacity-50">Add channel</button>
            <button type="button" onClick={() => setAdding(false)} className="rounded-full border border-white/10 px-4 py-2 text-xs">Cancel</button>
          </div>
        </form>
      ) : null}

      {loading ? <p className="p-4 text-xs text-zinc-400">Loading channels…</p> : null}
      {!loading && !rows.length ? <p className="p-4 text-xs text-zinc-400">No channels match.</p> : null}

      <div className="space-y-2">
        {rows.map((row) => {
          const isEditing = editingId === row.channelId;
          return (
            <div key={row.channelId} className="rounded-2xl border border-white/10 bg-white/[0.04] p-3">
              <div className="flex flex-wrap items-center gap-2.5">
                <div className="grid h-9 w-12 shrink-0 place-items-center overflow-hidden rounded bg-black">
                  {row.logo ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={row.logo} alt="" loading="lazy" className="max-h-full max-w-full object-contain" />
                  ) : <span className="text-xs text-zinc-500">TV</span>}
                </div>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-bold">
                    {row.name}
                    {row.altName ? <span className="ml-2 text-zinc-400">{row.altName}</span> : null}
                    {row.hero ? <span className="ml-2 rounded bg-red-600 px-1.5 py-0.5 text-[9px] font-black">HOMEPAGE</span> : null}
                    {row.hidden ? <span className="ml-2 rounded bg-zinc-700 px-1.5 py-0.5 text-[9px] font-black">HIDDEN</span> : null}
                    {sourceById.get(row.sourceId)?.enabled === false ? <span className="ml-2 rounded bg-zinc-700 px-1.5 py-0.5 text-[9px] font-black" title="This source is turned off, so /live does not offer it">SOURCE OFF</span> : null}
                  </p>
                  <p className="truncate text-[11px] text-zinc-500">
                    {sourceById.get(row.sourceId)?.label || row.sourceId} · {row.category}{row.tamil ? ' · Tamil' : ''} · {row.format}{row.keys.length ? ` · ${row.keys.length} key${row.keys.length === 1 ? '' : 's'}` : ''}
                  </p>
                  <p className="truncate text-[11px] text-zinc-600">{row.url}</p>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  <button type="button" onClick={() => { if (isEditing) { setEditingId(''); } else { setEditingId(row.channelId); setForm(rowToForm(row)); } }} className="rounded-full border border-white/10 px-3 py-1 text-[11px]">{isEditing ? 'Close' : 'Edit'}</button>
                  <button type="button" onClick={() => act(row, row.hidden ? 'unhide' : 'hide')} disabled={busy === row.channelId} className="rounded-full border border-white/10 px-3 py-1 text-[11px]">{row.hidden ? 'Unhide' : 'Hide'}</button>
                  <button type="button" onClick={() => act(row, row.hero ? 'unhero' : 'hero')} disabled={busy === row.channelId} className="rounded-full border border-white/10 px-3 py-1 text-[11px]">{row.hero ? 'Unpin' : 'Pin to homepage'}</button>
                  <button type="button" onClick={() => remove(row)} disabled={busy === row.channelId} className="rounded-full border border-red-500/40 px-3 py-1 text-[11px] text-red-200">Delete</button>
                </div>
              </div>

              {isEditing && form ? (
                <div className="mt-3 grid grid-cols-1 gap-2.5 border-t border-white/10 pt-3 md:grid-cols-2">
                  <label className="text-[11px] font-bold text-zinc-400">Name<input value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} className={field} /></label>
                  <label className="text-[11px] font-bold text-zinc-400">Tamil name<input value={form.altName} onChange={(event) => setForm({ ...form, altName: event.target.value })} className={field} /></label>
                  <label className="text-[11px] font-bold text-zinc-400 md:col-span-2">Stream URL<input value={form.url} onChange={(event) => setForm({ ...form, url: event.target.value })} className={field} /></label>
                  <label className="text-[11px] font-bold text-zinc-400">Logo URL<input value={form.logo} onChange={(event) => setForm({ ...form, logo: event.target.value })} className={field} /></label>
                  <label className="text-[11px] font-bold text-zinc-400">Category
                    <select value={form.category} onChange={(event) => setForm({ ...form, category: event.target.value })} className={field}>
                      {LIVE_CATEGORIES.map((entry) => <option key={entry.id} value={entry.id}>{entry.icon} {entry.name}</option>)}
                    </select>
                  </label>
                  <label className="text-[11px] font-bold text-zinc-400 md:col-span-2">ClearKey pairs (kid:key, comma separated)<input value={form.keys} onChange={(event) => setForm({ ...form, keys: event.target.value })} className={field} /></label>
                  <label className="text-[11px] font-bold text-zinc-400">Cookie<input value={form.cookie} onChange={(event) => setForm({ ...form, cookie: event.target.value })} className={field} /></label>
                  <label className="text-[11px] font-bold text-zinc-400">Referer<input value={form.referer} onChange={(event) => setForm({ ...form, referer: event.target.value })} className={field} /></label>
                  <label className="text-[11px] font-bold text-zinc-400 md:col-span-2">User-Agent<input value={form.userAgent} onChange={(event) => setForm({ ...form, userAgent: event.target.value })} className={field} /></label>
                  <div className="flex flex-wrap items-center gap-4 text-[12px] font-bold text-zinc-300 md:col-span-2">
                    <label className="flex items-center gap-2"><input type="checkbox" checked={form.tamil} onChange={(event) => setForm({ ...form, tamil: event.target.checked })} className="accent-red-600" /> Tamil channel</label>
                    <label className="flex items-center gap-2"><input type="checkbox" checked={form.forceProxy} onChange={(event) => setForm({ ...form, forceProxy: event.target.checked })} className="accent-red-600" /> Always play through the server relay</label>
                    <button type="button" onClick={() => saveEdit(row)} disabled={busy === row.channelId} className="ml-auto rounded-full bg-red-600 px-5 py-2 text-xs font-black text-white disabled:opacity-50">Save</button>
                  </div>
                </div>
              ) : null}
            </div>
          );
        })}
      </div>

      <div className="flex items-center gap-2 text-xs text-zinc-400">
        <span>{total} channel{total === 1 ? '' : 's'} · page {page} of {pages}</span>
        <button type="button" onClick={() => setPage((value) => Math.max(1, value - 1))} disabled={page <= 1} className="ml-auto rounded-full border border-white/10 px-3 py-1 disabled:opacity-40">← Prev</button>
        <button type="button" onClick={() => setPage((value) => Math.min(pages, value + 1))} disabled={page >= pages} className="rounded-full border border-white/10 px-3 py-1 disabled:opacity-40">Next →</button>
      </div>
    </div>
  );
}
