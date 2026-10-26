'use client';

import { useEffect, useRef, useState } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { Checkbox, Input, Segmented, Select } from '@/components/ui';

/**
 * Search and filters of the video library, kept in the address (shareable,
 * Back works). Typing searches after a short pause; every change goes back
 * to page 1.
 */
export function VideosFilters(props: { q: string; status: string; range: string; sort: string; mine: boolean }) {
  const router = useRouter();
  const path = usePathname();
  const params = useSearchParams();
  const [q, setQ] = useState(props.q);
  const first = useRef(true);

  const go = (patch: Record<string, string | null>) => {
    const next = new URLSearchParams(params.toString());
    for (const [k, v] of Object.entries(patch)) {
      if (v === null || v === '' || (k === 'status' && v === 'all') || (k === 'range' && v === 'all') || (k === 'sort' && v === 'newest')) next.delete(k);
      else next.set(k, v);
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
        </Select>
      </div>
      <div className="w-36">
        <Select controlSize="sm" value={props.sort} onChange={(e) => go({ sort: e.target.value })} aria-label="Sort">
          <option value="newest">Newest first</option>
          <option value="oldest">Oldest first</option>
          <option value="name">Name A–Z</option>
        </Select>
      </div>
      <Checkbox label="Only mine" checked={props.mine} onChange={(e) => go({ mine: e.target.checked ? '1' : null })} />
    </div>
  );
}
