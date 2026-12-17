'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Badge, Button, Empty, Field, IconButton, Input, Menu, Modal, Segmented, Spinner, Textarea, confirmDialog, toast } from '@/components/ui';
import { AutoRefresh } from '@/components/videos/AutoRefresh';
import { ChannelLinkError, detectChannel, LISTABLE, PLATFORM_LABEL, PLATFORMS, type ChannelKind, type Platform } from '@/lib/channels/platform';
import { ago, compact } from '@/lib/channels/format';
import type { ChannelSummary } from '@/lib/channels/store';
import { EditChannelDialog, ManagersDialog, ManagersLine, matches, MORE_ICON, Pager, PlatformBadge, send, setParam, useScan, type Manager } from './shared';

/** Cards on one page: 4 rows of 3. */
const PAGE_SIZE = 12;

export type ChannelCard = ChannelSummary & {
  canChange: boolean;
  managers: Manager[];
  managed: boolean;
  /** Ours: posts with a suggested app video to confirm. */
  suggestions?: number;
};

const CHANNEL_ICON = (
  <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    <path d="M4 11a9 9 0 0 1 9 9M4 4a16 16 0 0 1 16 16" />
    <circle cx="5" cy="19" r="1" />
  </svg>
);

/**
 * The channel cards of one tab of /channels: add, open, scan, rename, delete;
 * on ours, who manages it (the owner sets it: `users` are the people to pick).
 */
export function ChannelsGrid({
  channels: all,
  kind,
  users,
  member,
  platform: initial,
  q: initialQ = '',
  page: initialPage = 1,
}: {
  channels: ChannelCard[];
  kind: ChannelKind;
  users: Manager[] | null;
  member?: boolean;
  /** ?platform= from the address: the filter to start on. */
  platform?: string;
  /** ?q= and ?page= from the address. */
  q?: string;
  page?: number;
}) {
  const [adding, setAdding] = useState(false);
  // Filter by platform: only the platforms this tab has, each with its count; kept in the address (?platform=).
  const present = PLATFORMS.filter((p) => all.some((c) => c.platform === p));
  const [picked, setPicked] = useState<Platform | 'all'>(present.includes(initial as Platform) ? (initial as Platform) : 'all');
  const platform = picked !== 'all' && present.includes(picked) ? picked : 'all';
  const [q, setQ] = useState(initialQ);
  const [page, setPage] = useState(Math.max(1, initialPage));
  const onPlatform = platform === 'all' ? all : all.filter((c) => c.platform === platform);
  const channels = onPlatform.filter((c) => matches(q, c.name, c.handle, c.note, c.url, c.managers.map((m) => m.username).join(' ')));
  const pages = Math.max(1, Math.ceil(channels.length / PAGE_SIZE));
  const at = Math.min(page, pages);
  const shown = channels.slice((at - 1) * PAGE_SIZE, at * PAGE_SIZE);
  function goto(p: number) {
    setPage(p);
    setParam('page', p);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }
  function search(v: string) {
    setQ(v);
    setPage(1);
    setParam('q', v.trim());
    setParam('page', null);
  }
  function pick(p: Platform | 'all') {
    setPicked(p);
    setPage(1);
    setParam('page', null);
    const u = new URL(window.location.href);
    if (p === 'all') u.searchParams.delete('platform');
    else u.searchParams.set('platform', p);
    window.history.replaceState(null, '', u);
  }
  // A channel just added is read in the background: the list reloads itself until it is.
  const reading = all.some((c) => !c.lastScanAt);
  const own = kind === 'own';
  return (
    <>
      <AutoRefresh active={reading} />
      <div className="mb-2 flex min-h-9 flex-wrap items-center gap-2">
        {present.length > 1 && (
          <Segmented
            size="sm"
            value={platform}
            onChange={pick}
            options={[
              { id: 'all' as const, label: 'All', count: all.length },
              ...present.map((p) => ({ id: p, label: PLATFORM_LABEL[p], count: all.filter((c) => c.platform === p).length })),
            ]}
          />
        )}
        <div className="ml-auto flex w-full items-center gap-2 sm:w-auto">
          {all.length > 0 && (
            <Input
              type="search"
              controlSize="sm"
              value={q}
              onChange={(e) => search(e.target.value)}
              placeholder="Search name, handle, note…"
              aria-label="Search channels"
              className="min-w-0 flex-1 sm:w-[240px] sm:flex-none"
            />
          )}
          <Button size="sm" variant="primary" onClick={() => setAdding(true)} className="shrink-0">
            + Add channel
          </Button>
        </div>
      </div>
      <p className="mb-3 text-[13.5px] text-ink-3">
        {q.trim() && onPlatform.length
          ? `${channels.length} of ${onPlatform.length} channel${onPlatform.length === 1 ? '' : 's'} match`
          : onPlatform.length
            ? `${onPlatform.length} channel${onPlatform.length === 1 ? '' : 's'}`
            : own
              ? 'No channels of yours yet'
              : 'No competitors yet'}{' '}
        · scanned once a day{own && member ? ' · the ones you manage' : ''}
      </p>
      {onPlatform.length > 0 && channels.length === 0 ? (
        <Empty
          title="No channel matches"
          action={
            <Button variant="secondary" onClick={() => search('')}>
              Clear the search
            </Button>
          }
        >
          Nothing named or noted “{q.trim()}”{platform !== 'all' ? ` on ${PLATFORM_LABEL[platform]}` : ''}.
        </Empty>
      ) : channels.length === 0 ? (
        <Empty
          icon={CHANNEL_ICON}
          title={own ? 'Add your own channels' : 'Follow your competitors'}
          action={
            <Button variant="primary" onClick={() => setAdding(true)}>
              Add channel
            </Button>
          }
        >
          {own && member
            ? 'You see the channels of ours that you manage: the owner sets who manages each. A channel you add here is yours to manage.'
            : own
            ? 'Paste the link of your TikTok, YouTube, Instagram or Facebook channel to see each video’s views over time, and mark which app video each post is.'
            : 'Paste a competitor’s channel link to see which of their videos did far better than their usual (outliers), and clone those in one click.'}
        </Empty>
      ) : (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
          {shown.map((c) => (
            <Channel key={c.id} c={c} users={users} />
          ))}
        </div>
      )}
      <Pager page={at} size={PAGE_SIZE} total={channels.length} onPage={goto} />
      {adding && <AddChannelDialog kind={kind} onClose={() => setAdding(false)} />}
    </>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0">
      <p className="text-caption text-ink-3">{label}</p>
      <p className="truncate text-[15px] font-medium tabular-nums text-ink">{value}</p>
    </div>
  );
}

function Channel({ c, users }: { c: ChannelCard; users: Manager[] | null }) {
  const router = useRouter();
  const { scanning, scan } = useScan(c.id);
  const [editing, setEditing] = useState(false);
  const [managing, setManaging] = useState(false);
  const href = `/channels/${c.id}`;
  const title = c.name || c.handle;
  async function remove() {
    const ok = await confirmDialog({
      title: `Delete the channel "${title}"?`,
      message: `${c.videoCount === 0 ? 'It has no videos yet.' : c.videoCount === 1 ? 'Its 1 video and its numbers over time are removed from the app.' : `Its ${c.videoCount} videos and their numbers over time are removed from the app.`} Nothing changes on ${PLATFORM_LABEL[c.platform]}, and app videos stay.`,
      confirmLabel: 'Delete channel',
      danger: true,
    });
    if (!ok) return;
    const { ok: done, j } = await send(`/api/channels/${c.id}`, 'DELETE');
    if (!done) return toast.error(String(j.error ?? 'Could not delete the channel.'));
    toast.success('Channel deleted.');
    router.refresh();
  }
  async function move() {
    const to = c.kind === 'own' ? 'competitor' : 'own';
    const { ok, j } = await send(`/api/channels/${c.id}`, 'PATCH', { kind: to });
    if (!ok) return toast.error(String(j.error ?? 'Could not move the channel.'));
    toast.success(to === 'own' ? 'Moved to Our channels.' : 'Moved to Competitors.');
    router.refresh();
  }
  const status = scanning ? (
    <span className="inline-flex items-center gap-1.5 text-ink-3">
      <Spinner size={12} /> Scanning…
    </span>
  ) : !c.lastScanAt && c.reads !== 'hand' ? (
    <Badge tone="accent" pulse>
      Reading its videos…
    </Badge>
  ) : c.lastScanError || !c.lastScanAt ? (
    <span className={`line-clamp-3 ${c.reads !== 'hand' && c.lastScanAt ? 'text-warn' : 'text-ink-3'}`} title={c.lastScanError ?? undefined}>
      {c.reads !== 'hand' && c.lastScanAt
        ? `Last scan failed (${ago(c.lastScanAt)}): ${c.lastScanError}`
        : c.kind === 'own'
          ? 'Not read automatically: connect it in Settings › Meta app, save a key in Settings › ScrapeCreators, or add videos by link.'
          : 'Not read automatically: save a key in Settings › ScrapeCreators, or add videos by link and update their numbers by hand.'}
    </span>
  ) : (
    <span className="text-ink-3">
      Scanned {ago(c.lastScanAt)}
      {c.reads === 'meta' ? ' · through Meta' : c.reads === 'scrapecreators' ? ' · through ScrapeCreators' : c.reads === 'meta-likes' ? ' · through Meta, no views' : ''}
    </span>
  );
  return (
    <article className="flex min-w-0 flex-col gap-3 rounded-card border border-line bg-surface p-4 transition-shadow hover:shadow-pop">
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <div className="mb-1 flex flex-wrap items-center gap-1.5">
            <PlatformBadge platform={c.platform} />
            {c.outliers > 0 && <Badge tone="accent">{c.outliers} outlier{c.outliers === 1 ? '' : 's'}</Badge>}
            {(c.suggestions ?? 0) > 0 && (
              <Link href={href} title="Posts the scan found that are probably app videos tagged to this channel: open it to confirm">
                <Badge tone="warn">
                  {c.suggestions} to confirm
                </Badge>
              </Link>
            )}
          </div>
          <Link href={href} className="line-clamp-1 break-all text-[15px] font-medium text-ink hover:underline" title={title}>
            {title}
          </Link>
          <a href={c.url} target="_blank" rel="noreferrer" className="block truncate text-caption text-ink-3 hover:text-ink hover:underline">
            {c.name ? c.handle : `Open on ${PLATFORM_LABEL[c.platform]} ↗`}
          </a>
        </div>
      </div>
      {c.note && <p className="line-clamp-2 text-secondary text-ink-2">{c.note}</p>}
      {c.kind === 'own' && <ManagersLine managers={c.managers} className="-mt-1" />}
      <div className="grid grid-cols-4 gap-2">
        <Stat label="Videos" value={String(c.videoCount)} />
        <Stat label="Total views" value={c.totalViews > 0 ? compact(c.totalViews) : '–'} />
        <Stat label="Median" value={compact(c.medianViews)} />
        <Stat label="Followers" value={compact(c.followers)} />
      </div>
      <div className="text-caption">{status}</div>
      <div className="mt-auto flex items-center gap-1.5">
        <Button size="sm" variant="secondary" href={href} className="min-w-0 flex-1">
          Open
        </Button>
        {c.reads !== 'hand' && (
          <Button size="sm" variant="secondary" disabled={scanning} onClick={() => void scan()}>
            {scanning ? 'Scanning…' : 'Scan now'}
          </Button>
        )}
        <Menu
          label="More"
          trigger={(p) => (
            <IconButton size="sm" variant="secondary" label={p.title} onClick={p.onClick} aria-expanded={p['aria-expanded']} aria-haspopup={p['aria-haspopup']}>
              {MORE_ICON}
            </IconButton>
          )}
          items={[
            { label: 'Open on ' + PLATFORM_LABEL[c.platform], onSelect: () => window.open(c.url, '_blank', 'noopener') },
            'divider',
            { label: 'Name and note…', onSelect: () => setEditing(true), disabled: !c.canChange },
            c.kind === 'own' && users ? { label: 'Managers…', onSelect: () => setManaging(true) } : null,
            { label: c.kind === 'own' ? 'Move to Competitors' : 'Move to Our channels', onSelect: () => void move(), disabled: !c.canChange },
            { label: 'Delete channel', danger: true, onSelect: () => void remove(), disabled: !c.canChange },
          ]}
        />
      </div>
      {editing && <EditChannelDialog channel={c} onClose={() => setEditing(false)} />}
      {managing && users && <ManagersDialog channel={c} users={users} onClose={() => setManaging(false)} />}
    </article>
  );
}

/** Paste a channel link: the platform is shown as it is recognised; the first scan starts after adding. */
function AddChannelDialog({ kind: initial, onClose }: { kind: ChannelKind; onClose: () => void }) {
  const router = useRouter();
  const [url, setUrl] = useState('');
  const [kind, setKind] = useState<ChannelKind>(initial);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  let detected: { label: string; ok: boolean } | null = null;
  if (url.trim()) {
    try {
      const d = detectChannel(url);
      detected = {
        ok: true,
        label: `${PLATFORM_LABEL[d.platform]} · ${d.handle}${LISTABLE[d.platform] ? '' : ' — read by hand: add its videos by link (it needs a sign-in to list)'}`,
      };
    } catch (e) {
      detected = { ok: false, label: e instanceof ChannelLinkError ? e.message : 'Not a channel link.' };
    }
  }
  async function save() {
    if (!detected?.ok) return;
    setBusy(true);
    const { ok, j } = await send('/api/channels', 'POST', { url, kind, note });
    setBusy(false);
    if (!ok) return toast.error(String(j.error ?? 'Could not add the channel.'));
    const d = detectChannel(url);
    toast.success(
      LISTABLE[d.platform]
        ? 'Channel added. Reading its videos — this takes up to a minute or two.'
        : `Channel added. ${PLATFORM_LABEL[d.platform]} is read by hand: open it and add its videos by link.`,
    );
    onClose();
    // The tab it went to.
    router.push(kind === 'own' ? '/channels' : '/channels?tab=competitors');
    router.refresh();
  }
  return (
    <Modal
      open
      onClose={onClose}
      title="Add channel"
      description="TikTok, YouTube, Instagram or Facebook. Nothing signs in: the app reads what anyone can see."
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" disabled={busy || !detected?.ok} onClick={() => void save()}>
            {busy ? 'Adding…' : 'Add channel'}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <Field
          label="Channel link"
          hint={detected ? undefined : 'youtube.com/@name · tiktok.com/@name · instagram.com/name · facebook.com/page'}
          error={detected && !detected.ok ? detected.label : undefined}
        >
          <Input
            data-autofocus
            value={url}
            placeholder="https://www.tiktok.com/@brand"
            onChange={(e) => setUrl(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && void save()}
          />
        </Field>
        {detected?.ok && <p className="-mt-2 text-caption text-success">{detected.label}</p>}
        <Field label="Whose is it?">
          <Segmented
            size="sm"
            value={kind}
            onChange={setKind}
            options={[
              { id: 'own', label: 'Our channel' },
              { id: 'competitor', label: 'Competitor' },
            ]}
          />
        </Field>
        <Field label="Note (optional)">
          <Textarea value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} rows={2} placeholder="Why you follow it…" />
        </Field>
      </div>
    </Modal>
  );
}
