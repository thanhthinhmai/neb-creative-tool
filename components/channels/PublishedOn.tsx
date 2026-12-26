'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { Badge, Button } from '@/components/ui';
import { channelName, compact } from '@/lib/channels/format';
import { PLATFORM_LABEL, type Platform } from '@/lib/channels/platform';
import type { TargetStatus } from '@/lib/channels/rules';
import { TargetsDialog } from './ChannelPicker';
import { ProductLinks } from './ProductLinks';
import { PublishDialog } from './PublishDialog';

interface Target {
  id: string;
  channelId: string;
  channel: { id: string; platform: Platform; handle: string; name: string | null };
  status: TargetStatus;
  plannedAt: string | null;
  post: { url: string; views: number | null } | null;
}

interface Post {
  id: string;
  url: string;
  views: number | null;
  outlier: boolean;
  channel: { id: string; platform: Platform; handle: string; name: string | null };
}

/** One line of the list: a tag, or a post filed before tags existed. */
interface Line {
  key: string;
  channel: Target['channel'];
  status: TargetStatus;
  plannedAt: string | null;
  url: string | null;
  views: number | null;
  outlier: boolean;
}

const when = (iso: string) => new Date(iso).toLocaleString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const RANK: Record<TargetStatus, number> = { planned: 0, published: 1, skipped: 2 };

/**
 * The run page's channels: each of our channels the video is meant for, with
 * its state — to post (and when), posted (and its views), skipped — and the
 * posts filed before tags existed. "Channels…" is the same dialog as Videos ⋯ ›
 * Channels…; a finished video also has Mark as published… and its product link (ProductLinks).
 */
export function RunChannels({ runId, name, ready }: { runId: string; name: string; ready: boolean }) {
  const [lines, setLines] = useState<Line[] | null>(null);
  const [editing, setEditing] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [version, setVersion] = useState(0);
  const reload = useCallback(() => setVersion((v) => v + 1), []);

  useEffect(() => {
    let alive = true;
    const get = (url: string) => fetch(url, { cache: 'no-store' }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
    void Promise.all([get(`/api/video-targets?runId=${encodeURIComponent(runId)}`), get(`/api/channel-videos?runId=${encodeURIComponent(runId)}`)]).then(([t, p]) => {
      if (!alive) return;
      const targets: Target[] = Array.isArray(t?.targets) ? t.targets : [];
      const posts: Post[] = Array.isArray(p?.videos) ? p.videos : [];
      const out: Line[] = targets.map((x) => ({
        key: x.id,
        channel: x.channel,
        status: x.status,
        plannedAt: x.plannedAt,
        url: x.post?.url ?? null,
        views: x.post?.views ?? null,
        outlier: Boolean(posts.find((q) => q.url === x.post?.url)?.outlier),
      }));
      // Posts with no tag (filed before tags, or a competitor's channel): shown as posted.
      for (const q of posts)
        if (!out.some((l) => l.channel.id === q.channel.id))
          out.push({ key: q.id, channel: q.channel, status: 'published', plannedAt: null, url: q.url, views: q.views, outlier: q.outlier });
      out.sort((a, b) => RANK[a.status] - RANK[b.status] || (a.plannedAt ?? '9999').localeCompare(b.plannedAt ?? '9999'));
      setLines(out);
    });
    return () => {
      alive = false;
    };
  }, [runId, version]);

  if (lines === null) return null;
  const prefer = lines.filter((l) => l.status === 'planned').map((l) => l.channel.id);
  return (
    <div className="-mt-3 mb-5 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-caption text-ink-3" suppressHydrationWarning>
      <span>{lines.length ? 'Channels' : 'Not tagged to a channel yet'}</span>
      {lines.map((l) => (
        <span key={l.key} className="inline-flex items-center gap-1.5">
          <Link href={`/channels/${l.channel.id}`} className="text-ink-2 hover:text-ink hover:underline">
            {PLATFORM_LABEL[l.channel.platform]} · {channelName(l.channel)}
          </Link>
          {l.status === 'planned' && (
            <Badge tone="accent">
              To post{l.plannedAt ? ` · ${when(l.plannedAt)}` : ''}
            </Badge>
          )}
          {l.status === 'skipped' && <Badge>Skipped</Badge>}
          {l.status === 'published' &&
            (l.url ? (
              <a href={l.url} target="_blank" rel="noreferrer" className="hover:text-ink hover:underline" title="Open the post">
                <Badge tone="success">
                  Posted · {l.views != null ? `${compact(l.views)} views` : 'views not known yet'}
                  {l.outlier ? ' · outlier' : ''} ↗
                </Badge>
              </a>
            ) : (
              <Badge tone="success">Posted</Badge>
            ))}
        </span>
      ))}
      <Button size="sm" variant="ghost" onClick={() => setEditing(true)}>
        Channels…
      </Button>
      {ready && (
        <Button size="sm" variant="ghost" onClick={() => setPublishing(true)}>
          Mark as published…
        </Button>
      )}
      {ready && <ProductLinks runId={runId} />}
      {editing && <TargetsDialog runId={runId} name={name} onClose={() => setEditing(false)} onSaved={reload} />}
      {publishing && (
        <PublishDialog
          runId={runId}
          name={name}
          prefer={prefer}
          onClose={() => {
            setPublishing(false);
            reload();
          }}
        />
      )}
    </div>
  );
}
