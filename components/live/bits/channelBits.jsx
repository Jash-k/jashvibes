'use client';
import Link from 'next/link';
import { LIVE_CATEGORIES } from '@/lib/live/categories';

/** Compact channel card. `tv` enlarges it for 10-foot viewing. */
export function ChannelCard({ group, active = false, onPick, tv = false, tabIndex = 0 }) {
  return (
    <button
      type="button"
      tabIndex={tabIndex}
      data-ch-card="1"
      onClick={() => onPick?.(group)}
      aria-pressed={active}
      className={`relative block w-full overflow-hidden rounded-xl border text-left transition focus:outline-none focus-visible:ring-2 focus-visible:ring-red-500 ${
        active ? 'border-red-500 bg-red-950/25 ring-1 ring-red-500/60' : 'border-white/10 bg-white/[0.04] hover:border-white/25'
      }`}
    >
      <div className={`${tv ? 'aspect-video' : 'aspect-[16/10]'} grid place-items-center overflow-hidden bg-black`}>
        {group.logo ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={group.logo} alt="" loading="lazy" className="h-full w-full object-contain p-1.5" />
        ) : (
          <span className={tv ? 'text-2xl' : 'text-base'}>📺</span>
        )}
        {active ? <span className="absolute right-1 top-1 rounded bg-red-600 px-1 py-0.5 text-[8px] font-black tracking-wider">LIVE</span> : null}
      </div>
      <div className="px-1.5 py-1.5">
        <p className={`truncate font-bold text-white ${tv ? 'text-sm' : 'text-[11.5px]'}`}>{group.name}</p>
        <p className={`truncate text-zinc-400 ${tv ? 'text-xs' : 'text-[9.5px]'}`}>
          {group.variants?.length > 1 ? `${group.variants.length} streams` : (group.variants?.[0]?.sourceLabel || 'Live')}
        </p>
      </div>
    </button>
  );
}

function NavButton({ active, onClick, children, tv = false }) {
  return (
    <button
      type="button"
      data-nav="1"
      onClick={onClick}
      className={`flex w-full items-center gap-2 rounded-lg text-left font-bold transition focus:outline-none focus-visible:ring-2 focus-visible:ring-red-500 ${
        tv ? 'px-3 py-2.5 text-[15px]' : 'px-2.5 py-2 text-[12.5px]'
      } ${active ? 'bg-red-600/20 text-white shadow-[inset_3px_0_0_0_#e11d2e]' : 'text-zinc-400 hover:bg-white/5 hover:text-white'}`}
    >
      {children}
    </button>
  );
}

function categoryItems(counts = {}, favCount = 0) {
  return [
    { id: 'all', name: 'All channels', icon: '★', count: counts.all ?? 0 },
    { id: 'fav', name: 'Favorites', icon: '♥', count: favCount },
    ...LIVE_CATEGORIES.map((category) => ({ ...category, count: counts[category.id] ?? 0 })),
  ];
}

/** Desktop vertical category rail. */
export function CategoryRail({ active, onSelect, counts = {}, favCount = 0, tv = false }) {
  return (
    <nav className={tv ? 'space-y-1.5' : 'space-y-0.5'}>
      {categoryItems(counts, favCount).map((item) => (
        <NavButton key={item.id} active={active === item.id} tv={tv} onClick={() => onSelect(item.id)}>
          <span className="w-4 text-center text-[13px]">{item.icon}</span>
          <span className="truncate">{item.name}</span>
          <span className="ml-auto rounded-full bg-white/10 px-1.5 py-0.5 text-[9.5px] text-zinc-300">{item.count}</span>
        </NavButton>
      ))}
    </nav>
  );
}

/** Horizontal swipeable chips for phones. */
export function CategoryChips({ active, onSelect, counts = {}, favCount = 0 }) {
  return (
    <div className="flex gap-1.5 overflow-x-auto pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
      {categoryItems(counts, favCount).map((item) => (
        <button
          key={item.id}
          type="button"
          onClick={() => onSelect(item.id)}
          className={`flex shrink-0 items-center gap-1 rounded-full border px-2.5 py-1.5 text-[11.5px] font-bold transition ${
            active === item.id ? 'border-red-600 bg-red-600 text-white' : 'border-white/10 bg-white/[0.04] text-zinc-300'
          }`}
        >
          <span>{item.icon}</span>
          {item.name}
          <span className={`rounded-full px-1 text-[9px] ${active === item.id ? 'bg-white/20' : 'bg-white/10'}`}>{item.count}</span>
        </button>
      ))}
    </div>
  );
}

/** Tamil (default) or every Indian language the feeds carry. */
export function ScopeToggle({ scope, onScope }) {
  const options = [
    { id: 'tamil', label: 'தமிழ் · Tamil' },
    { id: 'all', label: 'All India' },
  ];
  return (
    <div role="group" aria-label="Language scope" className="flex shrink-0 rounded-full border border-white/10 bg-white/[0.04] p-0.5">
      {options.map((option) => (
        <button
          key={option.id}
          type="button"
          aria-pressed={scope === option.id}
          onClick={() => onScope(option.id)}
          className={`rounded-full px-3 py-1 text-[11px] font-black transition ${
            scope === option.id ? 'bg-red-600 text-white' : 'text-zinc-400 hover:text-white'
          }`}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

export function HomeLink({ className = '' }) {
  return (
    <Link href="/" title="Go to homepage"
      className={`grid place-items-center rounded-full border border-white/10 bg-white/[0.04] text-zinc-300 transition hover:border-red-500/60 hover:text-white ${className}`}>
      🏠
    </Link>
  );
}

/**
 * The viewer's own choice of source. One feed is shown at a time; this only
 * says which. Hidden when there is nothing to choose between.
 */
export function SourceSelect({ sources = [], value = '', defaultSource = '', onChange }) {
  const list = (sources || []).filter((source) => source.id !== 'manual');
  if (list.length < 2) return null;
  return (
    <label className="flex min-w-0 shrink-0 items-center gap-1.5 rounded-full border border-white/10 bg-white/[0.04] px-2.5 py-1 text-[11px] font-bold text-zinc-300">
      <span aria-hidden="true">📡</span>
      <span className="sr-only">Source</span>
      <select
        value={value}
        onChange={(event) => onChange?.(event.target.value)}
        aria-label="Source"
        title="Which source Live TV shows"
        className="max-w-[10rem] truncate bg-transparent text-[11px] font-black text-white outline-none"
      >
        {list.map((source) => (
          <option key={source.id} value={source.id} className="bg-zinc-900 text-white">
            {source.label}{source.id === defaultSource ? ' · default' : ''}
          </option>
        ))}
      </select>
    </label>
  );
}
