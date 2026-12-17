'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Badge, Button, Empty, Field, IconButton, Input, Menu, Modal, Notice, PageHeader, Segmented, Select, Table, Td, Th, confirmDialog, toast } from '@/components/ui';
import { AutoRefresh } from '@/components/videos/AutoRefresh';
import { PLATFORM_LABEL, type ChannelKind, type Platform } from '@/lib/channels/platform';
import { ago, compact, shortDate } from '@/lib/channels/format';
import type { ChannelVideoItem, VideoSort } from '@/lib/channels/store';
import type { ToPostItem } from '@/lib/channels/targets';
import type { SuggestionItem } from '@/lib/channels/suggest';
import { EditChannelDialog, ManagersDialog, ManagersLine, matches, MORE_ICON, Pager, send, setParam, useScan, type Manager } from './shared';

/** Videos on one page. */
const PAGE_SIZE = 25;
import { ToPostList } from './ToPostList';

export interface ChannelInfo {
  id: string;
  platform: Platform;
  kind: ChannelKind;
  url: string;
  handle: string;
  name: string | null;
  note: string | null;
  followers: number | null;
  medianViews: number | null;
  lastScanAt: string | null;
  lastScanError: string | null;
  canChange: boolean;
  /** How its videos are read: scan (TikTok, YouTube), meta, scrapecreators, meta-likes, or hand. */
  reads: 'scan' | 'meta' | 'scrapecreators' | 'meta-likes' | 'hand';
  /** Who manages it (ours only). */
  managers: Manager[];
}

type RunChoice = { id: string; name: string };

const SORTS: { id: VideoSort; label: string }[] = [
  { id: 'recent', label: 'Recent' },
  { id: 'views', label: 'Most views' },
  { id: 'score', label: 'Best score' },
];

/**
 * /channels/[id]: the channel's header and its videos with their numbers, score and trend;
 * ours also show who manages it (`users`: the owner's picker) and what is still to post there.
 */
export function ChannelDetail({
  channel: c,
  videos,
  runs,
  sort,
  q: initialQ = '',
  page: initialPage = 1,
  users,
  toPost,
  suggestions = {},
}: {
  channel: ChannelInfo;
  videos: ChannelVideoItem[];
  runs: RunChoice[];
  sort: VideoSort;
  /** ?q= and ?page= from the address. */
  q?: string;
  page?: number;
  users: Manager[] | null;
  toPost: ToPostItem[];
  /** Ours: by post id, the app videos it probably is (best first). */
  suggestions?: Record<string, SuggestionItem[]>;
}) {
  const router = useRouter();
  const { scanning, scan } = useScan(c.id);
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState(false);
  const [managing, setManaging] = useState(false);
  const listable = c.reads !== 'hand';
  const own = c.kind === 'own';
  const outliers = videos.filter((v) => v.outlier).length;
  const toConfirm = videos.filter((v) => !v.run && suggestions[v.id]?.length).length;
  const [q, setQ] = useState(initialQ);
  const [page, setPage] = useState(Math.max(1, initialPage));
  const found = videos.filter((v) => matches(q, v.title, v.run?.name, v.platformId));
  const pages = Math.max(1, Math.ceil(found.length / PAGE_SIZE));
  const at = Math.min(page, pages);
  const shown = found.slice((at - 1) * PAGE_SIZE, at * PAGE_SIZE);
  function search(v: string) {
    setQ(v);
    setPage(1);
    setParam('q', v.trim());
    setParam('page', null);
  }
  function goto(p: number) {
    setPage(p);
    setParam('page', p);
    document.getElementById('channel-videos')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
  /** The address for a sort, keeping the search (and going back to page 1). */
  const sortHref = (s: VideoSort) => {
    const p = new URLSearchParams();
    if (s !== 'recent') p.set('sort', s);
    if (q.trim()) p.set('q', q.trim());
    return p.size ? `/channels/${c.id}?${p}` : `/channels/${c.id}`;
  };
  const facts = [
    `${PLATFORM_LABEL[c.platform]} · ${c.handle}`,
    c.followers != null ? `${compact(c.followers)} followers` : null,
    c.medianViews != null ? `median ${compact(c.medianViews)} views` : null,
    c.lastScanAt && !c.lastScanError ? `scanned ${ago(c.lastScanAt)}` : null,
  ].filter(Boolean);
  return (
    <>
      <AutoRefresh active={listable && !c.lastScanAt} />
      <PageHeader
        eyebrow={own ? 'Our channel' : 'Competitor'}
        title={c.name || c.handle}
        back={{ href: own ? '/channels' : '/channels?tab=competitors', label: 'Channels' }}
        description={
          <>
            {facts.join(' · ')}
            {c.note && <span className="mt-1 block text-ink-2">{c.note}</span>}
            {own && <ManagersLine managers={c.managers} className="mt-1 block" inline />}
          </>
        }
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {listable && (
              <Button variant="secondary" disabled={scanning} onClick={() => void scan()}>
                {scanning ? 'Scanning…' : 'Scan now'}
              </Button>
            )}
            <Button variant="primary" onClick={() => setAdding(true)}>
              Add video by link
            </Button>
            <Menu
              label="More"
              align="end"
              trigger={(p) => (
                <IconButton variant="secondary" label={p.title} onClick={p.onClick} aria-expanded={p['aria-expanded']} aria-haspopup={p['aria-haspopup']}>
                  {MORE_ICON}
                </IconButton>
              )}
              items={[
                { label: `Open on ${PLATFORM_LABEL[c.platform]}`, onSelect: () => window.open(c.url, '_blank', 'noopener') },
                { label: 'Name and note…', onSelect: () => setEditing(true), disabled: !c.canChange },
                own && users ? { label: 'Managers…', onSelect: () => setManaging(true) } : null,
              ]}
            />
          </div>
        }
      />

      {!listable ? (
        <Notice tone="info" className="mb-4" title={`${PLATFORM_LABEL[c.platform]} is read by hand`}>
          {PLATFORM_LABEL[c.platform]} lists a profile&apos;s videos only to a signed-in account, and the app never signs in. Add each video with <b>Add video by link</b>; the
          app tries to read its numbers, and you can type them in with ⋯ › Edit numbers.{' '}
          {own ? (
            <>
              One of our own: connect it in <Link href="/settings?tab=meta" className="underline">Settings › Meta app</Link> and it is read by itself, views included.{' '}
            </>
          ) : null}
          A public profile we do not manage is read by itself once a key is saved in{' '}
          <Link href="/settings?tab=scrapecreators" className="underline">
            Settings › ScrapeCreators
          </Link>
          .
        </Notice>
      ) : c.reads === 'meta-likes' && !c.lastScanError ? (
        <Notice tone="info" className="mb-4" title="Read through Meta: likes and comments">
          Instagram gives another business or creator account&apos;s videos with their likes and comments, not their views. Type a view count in with ⋯ › Edit numbers when you need it.
        </Notice>
      ) : (
        c.lastScanError && (
          <Notice tone="warn" className="mb-4" title={`The last scan failed (${ago(c.lastScanAt)})`}>
            {c.lastScanError}
          </Notice>
        )
      )}

      {own && <ToPostList channelId={c.id} channelName={c.name || c.handle} items={toPost} />}

      <div id="channel-videos" className="mb-3 flex scroll-mt-4 flex-wrap items-center justify-between gap-2">
        <p className="mr-auto text-[13.5px] text-ink-3">
          {q.trim() ? `${found.length} of ` : ''}
          {videos.length} video{videos.length === 1 ? '' : 's'}
          {q.trim() ? ' match' : ''}
          {outliers ? ` · ${outliers} outlier${outliers === 1 ? '' : 's'} (3× the median or more)` : ''}
          {toConfirm ? ` · ${toConfirm} with a suggested app video to confirm` : ''}
        </p>
        {videos.length > 0 && (
          <Input
            type="search"
            controlSize="sm"
            value={q}
            onChange={(e) => search(e.target.value)}
            placeholder="Search title, app video…"
            aria-label="Search videos"
            className="w-full sm:w-[240px]"
          />
        )}
        <Segmented
          size="sm"
          options={SORTS}
          value={sort}
          onChange={(s) => {
            setPage(1);
            router.push(sortHref(s));
          }}
        />
      </div>

      {videos.length > 0 && found.length === 0 ? (
        <Empty
          title="No video matches"
          action={
            <Button variant="secondary" onClick={() => search('')}>
              Clear the search
            </Button>
          }
        >
          No title or app video has “{q.trim()}”.
        </Empty>
      ) : videos.length === 0 ? (
        <Empty
          title={listable && !c.lastScanAt ? 'Reading its videos…' : 'No videos yet'}
          action={
            <Button variant="primary" onClick={() => setAdding(true)}>
              Add video by link
            </Button>
          }
        >
          {listable
            ? 'The first scan lists the latest 40 videos with their views. It runs by itself once a day; Scan now reads them again.'
            : 'Paste the link of each video you want to follow.'}
        </Empty>
      ) : (
        <div className="rounded-card border border-line bg-surface">
          <Table>
            <thead>
              <tr>
                <Th>Video</Th>
                <Th numeric>Views</Th>
                <Th numeric>Likes</Th>
                <Th numeric>Comments</Th>
                <Th numeric>Score</Th>
                <Th>Views over time</Th>
                <Th>{own ? 'App video' : ''}</Th>
                <Th />
              </tr>
            </thead>
            <tbody>
              {shown.map((v) => (
                <VideoRow key={v.id} v={v} channel={c} runs={runs} suggested={v.run ? [] : (suggestions[v.id] ?? [])} />
              ))}
            </tbody>
          </Table>
        </div>
      )}
      <Pager page={at} size={PAGE_SIZE} total={found.length} onPage={goto} />

      {adding && <VideoDialog channel={c} runs={runs} onClose={() => setAdding(false)} />}
      {editing && <EditChannelDialog channel={c} onClose={() => setEditing(false)} />}
      {managing && users && <ManagersDialog channel={c} users={users} onClose={() => setManaging(false)} />}
    </>
  );
}

/** A tiny line of a video's views by day (oldest → newest). */
function Sparkline({ history }: { history: ChannelVideoItem['history'] }) {
  const pts = history.filter((h) => h.views != null) as { at: string; views: number }[];
  if (pts.length < 2) return <span className="text-caption text-ink-4">–</span>;
  const W = 84;
  const H = 24;
  const min = Math.min(...pts.map((p) => p.views));
  const max = Math.max(...pts.map((p) => p.views));
  const y = (v: number) => (max === min ? H / 2 : H - 2 - ((v - min) / (max - min)) * (H - 4));
  const x = (i: number) => (i / (pts.length - 1)) * (W - 2) + 1;
  const d = pts.map((p, i) => `${x(i).toFixed(1)},${y(p.views).toFixed(1)}`).join(' ');
  const first = pts[0];
  const last = pts[pts.length - 1];
  const gain = last.views - first.views;
  return (
    <span className="inline-flex items-center gap-2" title={`${compact(first.views)} on ${shortDate(first.at)} → ${compact(last.views)} on ${shortDate(last.at)}`}>
      <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} className="text-accent" aria-hidden>
        <polyline points={d} fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" strokeLinecap="round" />
      </svg>
      <span className="text-caption tabular-nums text-ink-3">{gain >= 0 ? `+${compact(gain)}` : compact(gain)}</span>
    </span>
  );
}

function Thumb({ src }: { src: string | null }) {
  const [broken, setBroken] = useState(false);
  return (
    <span className="block h-14 w-10 shrink-0 overflow-hidden rounded-md bg-subtle">
      {src && !broken && (
        // TikTok's covers are signed links that expire: a broken one is hidden until the next scan brings a fresh one.
        // eslint-disable-next-line @next/next/no-img-element
        <img src={src} alt="" loading="lazy" referrerPolicy="no-referrer" className="h-full w-full object-cover" onError={() => setBroken(true)} />
      )}
    </span>
  );
}

const duration = (s: number | null) => (s == null ? null : s >= 60 ? `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}` : `${Math.round(s)}s`);

function VideoRow({ v, channel: c, runs, suggested }: { v: ChannelVideoItem; channel: ChannelInfo; runs: RunChoice[]; suggested: SuggestionItem[] }) {
  const router = useRouter();
  const [editing, setEditing] = useState(false);
  const [linking, setLinking] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const own = c.kind === 'own';
  async function refresh() {
    setRefreshing(true);
    const { ok, j } = await send(`/api/channel-videos/${v.id}/refresh`, 'POST');
    setRefreshing(false);
    if (!ok) return toast.error(String(j.error ?? 'Could not read the video.'));
    toast.success('Numbers updated.');
    router.refresh();
  }
  async function unlink() {
    const { ok, j } = await send(`/api/channel-videos/${v.id}`, 'PATCH', { runId: null });
    if (!ok) return toast.error(String(j.error ?? 'Could not unlink.'));
    router.refresh();
  }
  async function remove() {
    const ok = await confirmDialog({
      title: 'Remove this video from the list?',
      message: `Its numbers over time are removed from the app. Nothing changes on ${PLATFORM_LABEL[c.platform]}.${v.source === 'scan' ? ' A scan adds it again while it is among the latest 40.' : ''}`,
      confirmLabel: 'Remove',
      danger: true,
    });
    if (!ok) return;
    const { ok: done, j } = await send(`/api/channel-videos/${v.id}`, 'DELETE');
    if (!done) return toast.error(String(j.error ?? 'Could not remove the video.'));
    router.refresh();
  }
  const meta = [v.publishedAt ? shortDate(v.publishedAt) : null, duration(v.durationS), v.source === 'manual' ? 'added by link' : null].filter(Boolean).join(' · ');
  return (
    <tr className="align-middle hover:bg-subtle">
      <Td className="min-w-[260px] py-2">
        <div className="flex items-center gap-3">
          <Thumb src={v.thumbnailUrl} />
          <div className="min-w-0">
            <a href={v.url} target="_blank" rel="noreferrer" className="line-clamp-2 break-words text-[14px] text-ink hover:underline" title={v.title || v.url}>
              {v.title || v.url}
            </a>
            {meta && <p className="text-caption text-ink-3">{meta}</p>}
          </div>
        </div>
      </Td>
      <Td numeric>{compact(v.views)}</Td>
      <Td numeric>{compact(v.likes)}</Td>
      <Td numeric>{compact(v.comments)}</Td>
      <Td numeric>
        <span className="inline-flex items-center justify-end gap-1.5 whitespace-nowrap">
          {v.score != null ? <span title="Views ÷ the channel's median views">×{v.score >= 10 ? Math.floor(v.score) : (Math.floor(v.score * 10) / 10).toFixed(1)}</span> : '–'}
          {v.outlier && <Badge tone="accent">Outlier</Badge>}
        </span>
      </Td>
      <Td>
        <Sparkline history={v.history} />
      </Td>
      <Td className="whitespace-nowrap">
        {own ? (
          v.run ? (
            <Link href={`/runs/${v.run.id}`} className="inline-block max-w-[180px] truncate align-middle text-[13.5px] text-ink hover:underline" title={v.run.name}>
              {v.run.name}
            </Link>
          ) : suggested.length ? (
            <Suggestion s={suggested[0]} more={suggested.length - 1} onOther={() => setLinking(true)} />
          ) : (
            <Button size="sm" variant="ghost" onClick={() => setLinking(true)}>
              Link to app video
            </Button>
          )
        ) : (
          <Button size="sm" variant={v.outlier ? 'accent' : 'secondary'} href={`/create?link=${encodeURIComponent(v.url)}`}>
            Clone this
          </Button>
        )}
      </Td>
      <Td className="w-12">
        <Menu
          label="More"
          align="end"
          trigger={(p) => (
            <IconButton size="sm" variant="ghost" label={p.title} onClick={p.onClick} aria-expanded={p['aria-expanded']} aria-haspopup={p['aria-haspopup']} disabled={refreshing}>
              {MORE_ICON}
            </IconButton>
          )}
          items={[
            { label: refreshing ? 'Reading…' : 'Refresh numbers', onSelect: () => void refresh(), disabled: refreshing },
            { label: 'Edit numbers…', onSelect: () => setEditing(true) },
            own && v.run ? { label: 'Link to another app video…', onSelect: () => setLinking(true) } : null,
            own && v.run ? { label: 'Unlink app video', onSelect: () => void unlink() } : null,
            { label: `Open on ${PLATFORM_LABEL[c.platform]}`, onSelect: () => window.open(v.url, '_blank', 'noopener') },
            'divider',
            { label: 'Remove from list', danger: true, onSelect: () => void remove(), disabled: !c.canChange },
          ]}
        />
        {editing && <VideoDialog channel={c} runs={runs} video={v} onClose={() => setEditing(false)} />}
        {linking && <LinkRunDialog video={v} runs={runs} onClose={() => setLinking(false)} />}
      </Td>
    </tr>
  );
}

/**
 * "Suggested: <video> [Confirm] [Not this]": the scan's guess of which app video
 * this post is (a video tagged to this channel, planned near its date, of about
 * its length, with words in common). Confirm links it like Link to app video.
 */
function Suggestion({ s, more, onOther }: { s: SuggestionItem; more: number; onOther: () => void }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  async function act(action: 'confirm' | 'dismiss') {
    setBusy(true);
    const { ok, j } = await send(`/api/post-suggestions/${s.id}`, 'POST', { action });
    setBusy(false);
    if (!ok) return toast.error(String(j.error ?? 'Could not save.'));
    toast.success(action === 'confirm' ? `Linked to "${s.runName}": it is posted on this channel now.` : 'Not suggested again.');
    router.refresh();
  }
  return (
    <div className="max-w-[230px] whitespace-normal" title={s.reasons.join(' · ')}>
      <p className="text-caption text-ink-3">
        Suggested{more > 0 ? ` (1 of ${more + 1})` : ''}:{' '}
        <Link href={`/runs/${s.runId}`} className="text-ink hover:underline">
          {s.runName}
        </Link>
      </p>
      {s.reasons.length > 0 && <p className="line-clamp-2 text-caption text-ink-4">{s.reasons.join(' · ')}</p>}
      <div className="mt-1 flex flex-wrap gap-1">
        <Button size="sm" variant="primary" disabled={busy} onClick={() => void act('confirm')}>
          Confirm
        </Button>
        <Button size="sm" variant="ghost" disabled={busy} onClick={() => void act('dismiss')}>
          Not this
        </Button>
        <Button size="sm" variant="ghost" disabled={busy} onClick={onOther}>
          Other…
        </Button>
      </div>
    </div>
  );
}

// Not a number ("25k"): sent as typed, so the server says so instead of JSON turning NaN into null (a cleared number).
const numOrNull = (s: string) => {
  if (s.trim() === '') return null;
  const n = Number(s.replace(/[,\s]/g, ''));
  return Number.isFinite(n) ? n : s.trim();
};
const asText = (n: number | null) => (n == null ? '' : String(n));
const localDay = (iso: string) => {
  const d = new Date(iso);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

/** Add a video by link (with optional numbers and app video), or edit one's numbers, date and title. */
function VideoDialog({ channel: c, runs, video, onClose }: { channel: ChannelInfo; runs: RunChoice[]; video?: ChannelVideoItem; onClose: () => void }) {
  const router = useRouter();
  const [url, setUrl] = useState('');
  const [views, setViews] = useState(asText(video?.views ?? null));
  const [likes, setLikes] = useState(asText(video?.likes ?? null));
  const [comments, setComments] = useState(asText(video?.comments ?? null));
  // The day as the table shows it (local), not the UTC day of the ISO string.
  const shownDay = video?.publishedAt ? localDay(video.publishedAt) : '';
  const [date, setDate] = useState(shownDay);
  const [title, setTitle] = useState(video?.title ?? '');
  const [runId, setRunId] = useState('');
  const [busy, setBusy] = useState(false);
  const adding = !video;
  async function save() {
    setBusy(true);
    const body: Record<string, unknown> = adding
      ? { url, views: numOrNull(views), likes: numOrNull(likes), comments: numOrNull(comments), publishedAt: date || null, ...(runId ? { runId } : {}) }
      : // The date goes only when it was changed: saving numbers never moves it.
        { views: numOrNull(views), likes: numOrNull(likes), comments: numOrNull(comments), ...(date !== shownDay ? { publishedAt: date || null } : {}), title };
    const { ok, j } = adding ? await send(`/api/channels/${c.id}/videos`, 'POST', body) : await send(`/api/channel-videos/${video.id}`, 'PATCH', body);
    setBusy(false);
    if (!ok) return toast.error(String(j.error ?? 'Could not save.'));
    const typed = [views, likes, comments].some((x) => x.trim() !== '');
    if (adding && j.readError)
      toast(
        typed
          ? 'Added with the numbers you typed: the site could not be read automatically.'
          : 'Video added. Its numbers could not be read; type them in with ⋯ › Edit numbers.',
        { tone: 'info' },
      );
    else toast.success(adding ? (j.existed ? 'That video was already on the list: updated.' : 'Video added.') : 'Saved.');
    onClose();
    router.refresh();
  }
  return (
    <Modal
      open
      onClose={onClose}
      title={adding ? 'Add video by link' : 'Edit numbers'}
      description={
        adding
          ? `The ${PLATFORM_LABEL[c.platform]} link of one video on ${c.name || c.handle}. The app reads its numbers when it can; what you type fills in what it cannot.`
          : 'Numbers you type become today’s numbers in the views-over-time line.'
      }
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" disabled={busy || (adding && !url.trim())} onClick={() => void save()}>
            {busy ? (adding ? 'Reading the video…' : 'Saving…') : adding ? 'Add video' : 'Save'}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        {adding ? (
          <Field label="Video link">
            <Input data-autofocus value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://…" />
          </Field>
        ) : (
          <Field label="Title">
            <Input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={300} />
          </Field>
        )}
        <div className="grid grid-cols-3 gap-3">
          <Field label="Views">
            <Input inputMode="numeric" value={views} onChange={(e) => setViews(e.target.value)} placeholder={adding ? 'auto' : ''} />
          </Field>
          <Field label="Likes">
            <Input inputMode="numeric" value={likes} onChange={(e) => setLikes(e.target.value)} placeholder={adding ? 'auto' : ''} />
          </Field>
          <Field label="Comments">
            <Input inputMode="numeric" value={comments} onChange={(e) => setComments(e.target.value)} placeholder={adding ? 'auto' : ''} />
          </Field>
        </div>
        <Field label="Published on" hint={adding ? 'Left empty, the date the site gives (when it can be read).' : undefined}>
          <Input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
        </Field>
        {adding && c.kind === 'own' && runs.length > 0 && (
          <Field label="App video (optional)" hint="The video made in the app that this post is.">
            <Select value={runId} onChange={(e) => setRunId(e.target.value)}>
              <option value="">None</option>
              {runs.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name}
                </option>
              ))}
            </Select>
          </Field>
        )}
      </div>
    </Modal>
  );
}

/** Which app video a post on our channel is. */
function LinkRunDialog({ video, runs, onClose }: { video: ChannelVideoItem; runs: RunChoice[]; onClose: () => void }) {
  const router = useRouter();
  const [runId, setRunId] = useState(video.run?.id ?? runs[0]?.id ?? '');
  const [busy, setBusy] = useState(false);
  async function save() {
    setBusy(true);
    const { ok, j } = await send(`/api/channel-videos/${video.id}`, 'PATCH', { runId });
    setBusy(false);
    if (!ok) return toast.error(String(j.error ?? 'Could not link.'));
    toast.success('Linked.');
    onClose();
    router.refresh();
  }
  return (
    <Modal
      open
      onClose={onClose}
      title="Link to app video"
      description={video.title || video.url}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" disabled={busy || !runId} onClick={() => void save()}>
            {busy ? 'Linking…' : 'Link'}
          </Button>
        </>
      }
    >
      {runs.length ? (
        <Field label="App video" hint="The video made in the app that this post is.">
          <Select data-autofocus value={runId} onChange={(e) => setRunId(e.target.value)}>
            {runs.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name}
              </option>
            ))}
          </Select>
        </Field>
      ) : (
        <p className="text-secondary text-ink-3">No app videos yet. Make one in Video Ads first.</p>
      )}
    </Modal>
  );
}
