'use client';
import { useState } from 'react';
import LiveChannelManager from './LiveChannelManager';
import LiveSourceManager from './LiveSourceManager';

/**
 * TvTab — Admin → TV. Two surfaces only: Sources (feeds, the default /live
 * opens with, on/off, sync) and Channels (search, edit, hide, delete, add by hand).
 */
export default function TvTab() {
  const [view, setView] = useState('sources');

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-2">
        <button type="button" onClick={() => setView('sources')} className={`rounded-full px-4 py-1.5 text-xs font-black ${view === 'sources' ? 'bg-red-600 text-white' : 'border border-white/10'}`}>
          📡 Sources &amp; Sync
        </button>
        <button type="button" onClick={() => setView('channels')} className={`rounded-full px-4 py-1.5 text-xs font-black ${view === 'channels' ? 'bg-red-600 text-white' : 'border border-white/10'}`}>
          📺 Channels
        </button>
      </div>

      {view === 'sources' ? <LiveSourceManager /> : <LiveChannelManager />}
    </div>
  );
}
