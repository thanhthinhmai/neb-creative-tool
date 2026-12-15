'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { compact } from '@/lib/channels/format';
import { PLATFORM_LABEL, type Platform } from '@/lib/channels/platform';

interface Post {
  id: string;
  url: string;
  views: number | null;
  outlier: boolean;
  channel: { id: string; platform: Platform; handle: string; name: string | null };
}

/**
 * Where this app video was published (/channels: Mark as published…), on its run page:
 * one line per post with its views, linked to the channel's page. Nothing when it was not.
 */
export function PublishedOn({ runId }: { runId: string }) {
  const [posts, setPosts] = useState<Post[]>([]);
  useEffect(() => {
    let alive = true;
    fetch(`/api/channel-videos?runId=${encodeURIComponent(runId)}`, { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => {
        if (alive && Array.isArray(j?.videos)) setPosts(j.videos);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [runId]);
  if (!posts.length) return null;
  return (
    <div className="-mt-3 mb-5 flex flex-wrap items-center gap-x-3 gap-y-1 text-caption text-ink-3">
      <span>Published on</span>
      {posts.map((p) => (
        <span key={p.id} className="inline-flex items-center gap-1">
          <Link href={`/channels/${p.channel.id}`} className="text-ink-2 hover:text-ink hover:underline">
            {PLATFORM_LABEL[p.channel.platform]} · {p.channel.name || p.channel.handle}
          </Link>
          <a href={p.url} target="_blank" rel="noreferrer" className="hover:text-ink hover:underline" title="Open the post">
            {p.views != null ? `${compact(p.views)} views` : 'views not known yet'}
            {p.outlier ? ' · outlier' : ''} ↗
          </a>
        </span>
      ))}
    </div>
  );
}
