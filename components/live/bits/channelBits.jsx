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
      className={`jlv-card${active ? ' is-active' : ''}`}
    >
      <div className={`${tv ? 'aspect-video' : 'aspect-[16/10]'} jlv-card-art`}>
        {group.logo ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={group.logo} alt="" loading="lazy" className="h-full w-full object-contain p-1.5" />
        ) : (
          <span className={tv ? 'text-2xl' : 'text-base'}>📺</span>
        )}
        {active ? <span className="jlv-live-dot">LIVE</span> : null}
      </div>
      <div className="jlv-card-text">
        <p className={`jlv-card-name ${tv ? 'is-tv' : ''}`}>{group.name}</p>
        <p className={`jlv-card-meta ${tv ? 'is-tv' : ''}`}>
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
      className={`jlv-rail-btn ${tv ? 'is-tv' : ''}${active ? ' is-active' : ''}`}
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
          <span className="jlv-rail-count">{item.count}</span>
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
          className={`jlv-chip${active === item.id ? ' is-active' : ''}`}
        >
          <span>{item.icon}</span>
          {item.name}
          <span className="jlv-chip-count">{item.count}</span>
        </button>
      ))}
    </div>
  );
}

/** Tamil (default) or every Indian language the feeds carry. */
export function ScopeToggle({ scope, onScope }) {
  const options = [
    { id: 'tamil', short: 'தமிழ்', long: '· Tamil' },
    { id: 'all', short: 'All', long: 'India' },
  ];
  return (
    <div role="group" aria-label="Language scope" className="jlv-seg">
      {options.map((option) => (
        <button
          key={option.id}
          type="button"
          aria-pressed={scope === option.id}
          onClick={() => onScope(option.id)}
          className={`jlv-seg-btn${scope === option.id ? ' is-active' : ''}`}
        >
          {option.short}<span className="jlv-scope-long"> {option.long}</span>
        </button>
      ))}
    </div>
  );
}

export function HomeLink({ className = '' }) {
  return (
    <Link href="/" title="Go to homepage"
      className={`jlv-icon ${className}`}>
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
    <label className="jlv-source flex min-w-0 shrink-0 items-center gap-1.5 text-zinc-300">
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
