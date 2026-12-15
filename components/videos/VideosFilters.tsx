'use client';

import { useEffect, useRef, useState } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { Checkbox, Input, Segmented, Select } from '@/components/ui';
import type { Platform } from '@/lib/channels/platform';
import { channelPickLabel } from '@/lib/channels/format';

export interface ChannelOption {
  id: string;
  platform: Platform;
  handle: string;
  name: string | null;
  /** The person looking manages it. */
  managed: boolean;
}

/**
 * Search and filters of the video library, kept in the address (shareable,
 * Back works). Typing searches after a short pause; every change goes back
 * to page 1. The channel filters (which of our channels a video is meant
 * for, and whether it went out there) are in the address too.
 */
export function VideosFilters(props: {
  q: string;
  status: string;
  range: string;
  from: string | null;
  to: string | null;
  sort: string;
  mine: boolean;
  channel: string | null;
  myChannels: boolean;
  posting: string;
  channels: ChannelOption[];
}) {
  const router = useRouter();
  const path = usePathname();
  const params = useSearchParams();
  const [q, setQ] = useState(props.q);
  const first = useRef(true);

  const go = (patch: Record<string, string | null>) => {
    const next = new URLSearchParams(params.toString());
    for (const [k, v] of Object.entries(patch)) {
      if (v === null || v === '' || (k === 'status' && v === 'all') || (k === 'range' && v === 'all') || (k === 'sort' && v === 'newest') || (k === 'posting' && v === 'all'))
        next.delete(k);
      else next.set(k, v);
    }
    // Dates belong to the custom range only.
    if (next.get('range') !== 'custom') {
      next.delete('from');
      next.delete('to');
    }
    next.delete('page');
    const s = next.toString();
    router.replace(s ? `${path}?${s}` : path);
  };

  // Search after the person stops typing.
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    const t = setTimeout(() => go({ q: q.trim() || null }), 350);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q]);

  return (
    <div className="mb-5 flex flex-wrap items-center gap-2">
      <div className="relative min-w-[220px] flex-1 sm:max-w-[320px]">
        <svg
          className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-ink-4"
          width="16"
          height="16"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          aria-hidden
        >
          <circle cx="11" cy="11" r="7" />
          <path d="m20 20-3.5-3.5" />
        </svg>
        <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search by name or product" aria-label="Search videos" className="pl-9" />
      </div>
      <Segmented
        size="sm"
        value={props.status}
        onChange={(v) => go({ status: v })}
        options={[
          { id: 'all', label: 'Any status' },
          { id: 'ready', label: 'Ready' },
          { id: 'review', label: 'Needs review' },
          { id: 'working', label: 'Working' },
          { id: 'failed', label: 'Failed' },
        ]}
      />
      <div className="w-36">
        <Select controlSize="sm" value={props.range} onChange={(e) => go({ range: e.target.value })} aria-label="When">
          <option value="all">Any time</option>
          <option value="today">Today</option>
          <option value="week">Last 7 days</option>
          <option value="month">Last 31 days</option>
          <option value="custom">From – to…</option>
        </Select>
      </div>
      {props.range === 'custom' && (
        <span className="flex items-center gap-1.5 text-[13px] text-ink-3">
          <Input type="date" controlSize="sm" value={props.from ?? ''} max={props.to ?? undefined} onChange={(e) => go({ from: e.target.value || null })} aria-label="From" className="w-[150px]" />
          –
          <Input type="date" controlSize="sm" value={props.to ?? ''} min={props.from ?? undefined} onChange={(e) => go({ to: e.target.value || null })} aria-label="To" className="w-[150px]" />
        </span>
      )}
      <div className="w-36">
        <Select controlSize="sm" value={props.sort} onChange={(e) => go({ sort: e.target.value })} aria-label="Sort">
          <option value="newest">Newest first</option>
          <option value="oldest">Oldest first</option>
          <option value="name">Name A–Z</option>
        </Select>
      </div>
      <Checkbox label="Only mine" checked={props.mine} onChange={(e) => go({ mine: e.target.checked ? '1' : null })} />
      {props.channels.length > 0 && (
        <div className="flex basis-full flex-wrap items-center gap-2">
          <div className="w-52">
            {/* "No channel" has no posting state: To post / Posted / Skipped and My channels go with it. */}
            <Select
              controlSize="sm"
              value={props.channel ?? ''}
              onChange={(e) => go(e.target.value === 'none' ? { channel: 'none', posting: null, mych: null } : { channel: e.target.value || null })}
              aria-label="Channel"
            >
              <option value="">Any channel</option>
              {props.channels.map((c) => (
                <option key={c.id} value={c.id}>
                  {`${channelPickLabel(c)}${c.managed ? ' (mine)' : ''}`}
                </option>
              ))}
              <option value="none">No channel</option>
            </Select>
          </div>
          {props.channel !== 'none' && (
            <Segmented
              size="sm"
              value={props.posting}
              onChange={(v) => go({ posting: v })}
              options={[
                { id: 'all', label: 'All' },
                { id: 'planned', label: 'To post' },
                { id: 'published', label: 'Posted' },
                { id: 'skipped', label: 'Skipped' },
              ]}
            />
          )}
          {props.channel !== 'none' && props.channels.some((c) => c.managed) && (
            <Checkbox label="My channels" checked={props.myChannels} onChange={(e) => go({ mych: e.target.checked ? '1' : null })} />
          )}
        </div>
      )}
    </div>
  );
}
