'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { LOCAL_ONLY_NOTE, shareLinkOf } from '@/lib/shareLink';
import { Badge, Button, Field, IconButton, Input, KindTag, Menu, Modal, confirmDialog, toast, type Tone } from '@/components/ui';
import { SaveTemplateDialog, useTemplateSave } from '../templates/SaveTemplateButton';
import { LibraryCard } from './LibraryCard';
import { PublishDialog } from '../channels/PublishDialog';
import { TagChannelsDialog, TargetsDialog, type OwnChannel } from '../channels/ChannelPicker';
import { chipWhen, compact } from '@/lib/channels/format';
import { chipText, type TargetChip } from '@/lib/channels/rules';

/**
 * The video cards of /videos and what can be done with them: open, download
 * (rendered afresh first when the video changed since), share for review,
 * rename, make again for another product, keep as a template, tag the
 * channels it is meant for and mark where it was published (/channels), delete — one at a time or for the ticked ones
 * (ZIP download, one review link, delete).
 * A video still being made is not deleted (the server refuses it); members
 * change only the videos they made.
 */

export interface VideoCard {
  id: string;
  name: string;
  kind: string;
  statusLabel: string;
  statusTone: Tone;
  ready: boolean;
  resting: boolean;
  date: string;
  seconds: number | null;
  frame: string | null;
  exportUrl: string | null;
  outdated: boolean;
  projectId: string | null;
  productName: string | null;
  templateId: string | null;
  /** An Edit video upload: it opens on Edit video, not in the timeline editor. */
  editId: string | null;
  /** Why it cannot be saved as a template (lib/social/templateCheck.ts); null when it can. */
  templateBlocked: string | null;
  saving: boolean;
  shared: boolean;
  shareToken: string | null;
  review: { status: 'approved' | 'changes'; comment: string; by: string; at: string } | null;
  reviewOld: boolean;
  maker: string | null;
  canChange: boolean;
  /** The library folder it is filed in (/folders); null = none. */
  folderId: string | null;
  /** The channels it is meant for and where it went out (video_targets, plus posts filed before tags): posted first (sortChips). */
  chips: TargetChip[];
}


/**
 * The channels a video is meant for, as small chips with their state: "TikTok @x · posted · 25K views",
 * "TikTok @x · to post · 18/12 10:00" (the card date's style). Posted ones come first (sortChips), two are
 * shown, the rest behind "+N"; a long chip wraps rather than cut the time; each opens its channel's page.
 */
function ChannelChips({ chips }: { chips: TargetChip[] }) {
  if (!chips.length) return null;
  const shown = chips.slice(0, 2);
  const tone = (c: TargetChip) => (c.status === 'published' ? 'text-success' : c.status === 'planned' ? 'text-accent' : 'text-ink-4');
  return (
    <div className="flex flex-wrap gap-1" title={chips.map((c) => chipText(c, compact, chipWhen)).join('\n')} suppressHydrationWarning>
      {shown.map((c) => (
        <Link
          key={c.id ?? c.channelId}
          href={`/channels/${c.channelId}`}
          className="inline-flex max-w-full items-start gap-1 rounded-xl border border-line bg-subtle px-2 py-0.5 text-[11.5px] leading-snug text-ink-2 hover:border-line-strong hover:text-ink"
        >
          <span className={tone(c)} aria-hidden>
            ●
          </span>
          <span className="min-w-0 break-words" suppressHydrationWarning>
            {chipText(c, compact, chipWhen)}
          </span>
        </Link>
      ))}
      {chips.length > 2 && <span className="rounded-full border border-line px-2 py-0.5 text-[11.5px] text-ink-3">+{chips.length - 2}</span>}
    </div>
  );
}

export interface FolderChoice {
  id: string;
  name: string;
}

const ICON = {
  download: (
    <svg
      width="17"
      height="17"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <path d="M12 3v12m0 0-4.5-4.5M12 15l4.5-4.5M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2" />
    </svg>
  ),
  more: (
    <svg width="17" height="17" viewBox="0 0 24 24" fill="currentColor" aria-hidden>
      <circle cx="5" cy="12" r="1.7" />
      <circle cx="12" cy="12" r="1.7" />
      <circle cx="19" cy="12" r="1.7" />
    </svg>
  ),
};

/** The file a response carries, saved under the name the server gave it. */
async function saveResponse(res: Response, fallback: string) {
  const cd = res.headers.get('content-disposition') ?? '';
  const name = decodeURIComponent(/filename\*=UTF-8''([^;]+)/.exec(cd)?.[1] ?? /filename="([^"]+)"/.exec(cd)?.[1] ?? fallback);
  const blob = await res.blob();
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
}

/** Render the video afresh (the worker does it) and wait for the file. */
async function renderThenWait(id: string): Promise<boolean> {
  const start = await fetch(`/api/editor/${id}/export`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }).catch(() => null);
  if (!start?.ok) {
    const j = start ? await start.json().catch(() => ({})) : {};
    toast.error(j.error ?? 'Could not start the export.');
    return false;
  }
  toast.info('Exporting — the download starts when the file is ready.');
  const deadline = Date.now() + 15 * 60_000;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 3000));
    const s = await fetch(`/api/editor/${id}/export`, { cache: 'no-store' })
      .then((r) => r.json())
      .catch(() => null);
    if (!s) continue;
    if (s.status === 'failed') {
      toast.error(s.error ?? 'The export failed.');
      return false;
    }
    if (!s.stale && s.status === 'done' && !s.outdated) return true;
  }
  toast.error('The export is taking too long — is the worker running? (Settings › Worker)');
  return false;
}

export async function downloadVideo(v: Pick<VideoCard, 'id' | 'name' | 'exportUrl'>) {
  let res = await fetch(`/api/videos/${v.id}/download`).catch(() => null);
  if (res?.status === 409) {
    const ok = await confirmDialog({
      title: v.exportUrl ? 'The export is out of date' : 'Not exported yet',
      message: v.exportUrl
        ? 'The video changed since it was exported. Export it again now (about a minute), or cancel to download the older file.'
        : 'Export the video now? It takes about a minute; the download starts when it is ready.',
      confirmLabel: 'Export and download',
    });
    if (ok) {
      if (!(await renderThenWait(v.id))) return;
      res = await fetch(`/api/videos/${v.id}/download`).catch(() => null);
    } else if (v.exportUrl) res = await fetch(`/api/videos/${v.id}/download?any=1`).catch(() => null);
    else return;
  }
  if (!res?.ok) {
    const j = res ? await res.json().catch(() => ({})) : {};
    toast.error(j.error ?? 'Could not download.');
    return;
  }
  await saveResponse(res, `${v.name}.mp4`);
}

async function shareLink(ids: string[]): Promise<string | null> {
  const res = await fetch('/api/videos/share', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ids }) }).catch(
    () => null,
  );
  const j = res ? await res.json().catch(() => ({})) : {};
  if (!res?.ok || !j.path) {
    toast.error(j.error ?? 'Could not make the link.');
    return null;
  }
  const { url, local } = shareLinkOf(j, window.location.origin);
  await navigator.clipboard?.writeText(url).catch(() => {});
  toast(local ? `Review link copied. ${LOCAL_ONLY_NOTE}` : 'Review link copied — send it to whoever approves.', {
    tone: local ? 'info' : 'success',
    duration: local ? 9000 : undefined,
    action: { label: 'Open', onClick: () => window.open(url, '_blank') },
  });
  return url;
}

export function VideosGrid({ items, folders = [], channels }: { items: VideoCard[]; folders?: FolderChoice[]; channels?: OwnChannel[] }) {
  const router = useRouter();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  // "Select" shows every checkbox (they otherwise appear on hover, or always on a phone).
  const [selecting, setSelecting] = useState(false);
  // Which cards belong to an A/B hook test (lib/social/variants.ts): letter and test size.
  const [ab, setAb] = useState<Record<string, { label: string; count: number }>>({});
  const idsKey = items.map((v) => v.id).join(',');
  useEffect(() => {
    if (!idsKey) return;
    let alive = true;
    void fetch(`/api/videos/variants?ids=${idsKey}`, { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => alive && j && setAb(j.variants ?? {}))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [idsKey]);
  const [busy, setBusy] = useState<string | null>(null);
  const [moving, setMoving] = useState<string[] | null>(null);
  const [tagging, setTagging] = useState<string[] | null>(null);

  function toggle(id: string, on: boolean) {
    setSelected((cur) => {
      const n = new Set(cur);
      if (on) n.add(id);
      else n.delete(id);
      return n;
    });
  }
  const chosen = items.filter((v) => selected.has(v.id));

  async function deleteSelected() {
    const list = chosen.filter((v) => v.canChange);
    if (!list.length) return toast.error('None of these is yours to delete.');
    const ok = await confirmDialog({
      title: `Delete ${list.length} video${list.length > 1 ? 's' : ''}?`,
      message: `Their shots, clips and plans are removed, and their files go to the trash (emptied after a week). Templates saved from them are kept.${list.length < chosen.length ? ` ${chosen.length - list.length} not yours stay.` : ''}`,
      confirmLabel: 'Delete',
      danger: true,
    });
    if (!ok) return;
    setBusy('delete');
    const failed: string[] = [];
    for (const v of list) {
      const res = await fetch(`/api/videos/${v.id}`, { method: 'DELETE' }).catch(() => null);
      if (!res?.ok) {
        const j = res ? await res.json().catch(() => ({})) : {};
        failed.push(`${v.name}: ${j.error ?? 'could not delete'}`);
      }
    }
    setBusy(null);
    setSelected(new Set());
    if (failed.length) toast.error(`${list.length - failed.length} deleted. Not deleted — ${failed.join(' · ')}`);
    else toast.success(`${list.length} deleted.`);
    router.refresh();
  }

  async function zipSelected() {
    setBusy('zip');
    const res = await fetch('/api/videos/zip', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ids: [...selected] }),
    }).catch(() => null);
    setBusy(null);
    if (!res?.ok) {
      const j = res ? await res.json().catch(() => ({})) : {};
      return toast.error(j.error ?? 'Could not make the ZIP.');
    }
    const skipped = JSON.parse(decodeURIComponent(res.headers.get('x-skipped') ?? '%5B%5D')) as string[];
    await saveResponse(res, 'videos.zip');
    if (skipped.length) toast.info(`Left out (no up-to-date export): ${skipped.join(', ')}`);
  }

  return (
    <>
      <div
        className={
          selected.size
            ? 'sticky top-14 z-20 -mx-1 mb-3 flex min-h-12 flex-wrap items-center gap-2 rounded-card border border-line bg-surface/95 px-3 py-2 shadow-pop backdrop-blur md:top-2'
            : 'mb-3 flex min-h-9 flex-wrap items-center justify-end gap-2'
        }
      >
        {selected.size ? (
          <>
            <span className="text-[14px] font-medium">{selected.size} selected</span>
            <Button size="sm" variant="ghost" onClick={() => setSelected(new Set(items.map((v) => v.id)))}>
              Select all {items.length}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                setSelected(new Set());
                setSelecting(false);
              }}
            >
              Cancel
            </Button>
            <span className="ml-auto flex flex-wrap gap-2">
              <Button size="sm" disabled={Boolean(busy)} onClick={() => void zipSelected()}>
                {busy === 'zip' ? 'Zipping…' : 'Download ZIP'}
              </Button>
              <Button size="sm" disabled={Boolean(busy)} onClick={() => void shareLink([...selected]).then(() => router.refresh())}>
                Share for review
              </Button>
              <Button size="sm" disabled={Boolean(busy)} onClick={() => setMoving([...selected])}>
                Move to folder
              </Button>
              <Button size="sm" disabled={Boolean(busy)} onClick={() => setTagging([...selected])}>
                Tag channels
              </Button>
              <Button size="sm" variant="danger" disabled={Boolean(busy)} onClick={() => void deleteSelected()}>
                {busy === 'delete' ? 'Deleting…' : `Delete ${selected.size}`}
              </Button>
            </span>
          </>
        ) : (
          <Button size="sm" variant="ghost" onClick={() => setSelecting((s) => !s)} title="Tick videos to download, share, file or delete several at once">
            {selecting ? 'Done' : 'Select'}
          </Button>
        )}
      </div>

      <div className="grid grid-cols-1 gap-4 min-[420px]:grid-cols-2 md:grid-cols-3 xl:grid-cols-4 2xl:grid-cols-5">
        {items.map((v) => (
          <Card
            key={v.id}
            v={v}
            ab={ab[v.id] ?? null}
            folderName={folders.find((f) => f.id === v.folderId)?.name ?? null}
            selected={selected.has(v.id)}
            anySelected={selected.size > 0 || selecting}
            onToggle={toggle}
            onMove={() => setMoving([v.id])}
            channels={channels}
          />
        ))}
      </div>
      {tagging && (
        <TagChannelsDialog
          runIds={tagging}
          channels={channels}
          onClose={(done) => {
            setTagging(null);
            if (done) setSelected(new Set());
          }}
        />
      )}
      {moving && (
        <MoveDialog
          ids={moving}
          current={moving.length === 1 ? (items.find((v) => v.id === moving[0])?.folderId ?? null) : undefined}
          folders={folders}
          onClose={(done) => {
            setMoving(null);
            if (done) setSelected(new Set());
          }}
        />
      )}
    </>
  );
}

function Card({
  v,
  ab,
  folderName,
  selected,
  anySelected,
  onToggle,
  onMove,
  channels,
}: {
  v: VideoCard;
  ab: { label: string; count: number } | null;
  folderName: string | null;
  selected: boolean;
  anySelected: boolean;
  onToggle: (id: string, on: boolean) => void;
  onMove: () => void;
  channels?: OwnChannel[];
}) {
  const router = useRouter();
  const [renaming, setRenaming] = useState(false);
  const [saving, setSaving] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [targeting, setTargeting] = useState(false);
  // Polled only while a save runs (the list says so, or one was just started here).
  const [track, setTrack] = useState(v.saving);
  const { save, setSave } = useTemplateSave(track && v.projectId ? v.projectId : null);
  const [downloading, setDownloading] = useState(false);

  async function remove() {
    const ok = await confirmDialog({
      title: `Delete "${v.name}"?`,
      message: 'Its shots, clips and plan are removed, and its files go to the trash (emptied after a week). Templates saved from it are kept.',
      confirmLabel: 'Delete',
      danger: true,
    });
    if (!ok) return;
    const res = await fetch(`/api/videos/${v.id}`, { method: 'DELETE' }).catch(() => null);
    const j = res ? await res.json().catch(() => ({})) : {};
    if (!res?.ok) toast.error(j.error ?? 'Could not delete.');
    else {
      toast.success('Deleted.');
      router.refresh();
    }
  }

  async function unshare() {
    const res = await fetch('/api/videos/share', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ids: [v.id], revoke: true }),
    }).catch(() => null);
    if (res?.ok) {
      toast.success('The review link no longer works.');
      router.refresh();
    } else toast.error('Could not stop sharing.');
  }

  // An Edit video upload opens where it was made; its run page and timeline editor are not its home.
  const home = v.editId ? `/edit-video/${v.editId}` : `/runs/${v.id}`;
  const remake = v.templateId ? `/create?template=${v.templateId}` : v.projectId ? `/create?remake=${v.id}` : null;
  const tplState = save?.status === 'working' ? 'saving' : save?.status === 'done' && save.templateId ? 'done' : null;

  return (
    <LibraryCard
      selected={selected}
      aspect="4/5"
      media={
        <Link href={home} className="block h-full w-full" aria-label={v.name}>
          {v.frame ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={v.frame} alt="" className="h-full w-full object-cover" />
          ) : (
            <span className="grid h-full w-full place-items-center text-[13px] text-ink-3">No frame yet</span>
          )}
        </Link>
      }
      overlay={
        <>
          <label
            className={`grid size-7 cursor-pointer place-items-center rounded-md bg-surface/95 shadow transition ${selected || anySelected ? 'opacity-100' : 'opacity-100 sm:opacity-0 sm:group-hover:opacity-100 sm:focus-within:opacity-100'}`}
            title="Select"
          >
            <input type="checkbox" checked={selected} onChange={(e) => onToggle(v.id, e.target.checked)} className="size-4 accent-[var(--color-accent)]" />
          </label>
          <span className="flex flex-wrap justify-end gap-1">
            {v.review && (
              <Badge
                tone={v.review.status === 'approved' ? 'success' : 'warn'}
                title={`${v.review.by}: ${v.review.comment || ''}${v.reviewOld ? ' (about an earlier cut)' : ''}`}
              >
                {v.review.status === 'approved' ? '✓ Approved' : '✎ Changes'}
                {v.reviewOld ? ' · old cut' : ''}
              </Badge>
            )}
            {v.shared && !v.review && <Badge tone="accent">Shared</Badge>}
          </span>
        </>
      }
    >
      <div className="flex flex-wrap items-center gap-1.5">
        <KindTag>{v.kind === 'edit' ? 'Edit video' : v.kind}</KindTag>
        <Badge tone={v.statusTone}>{v.statusLabel}</Badge>
        {ab && (
          <Badge tone="accent" title={`Opening ${ab.label} of an A/B test with ${ab.count} variants`}>
            A/B · {ab.label} of {ab.count}
          </Badge>
        )}
      </div>
      <Link href={home} className="line-clamp-2 break-words text-[14.5px] font-medium leading-snug text-ink hover:underline" title={v.name}>
        {v.name}
      </Link>
      <p className="truncate text-[13px] text-ink-3">
        {v.date}
        {v.seconds ? ` · ${v.seconds.toFixed(0)}s` : ''}
        {v.maker ? ` · by ${v.maker}` : ''}
      </p>
      <ChannelChips chips={v.chips} />
      {folderName && (
        <Link href={`/videos?folder=${v.folderId}`} className="truncate text-[12.5px] text-ink-3 hover:text-ink hover:underline" title={`In the folder ${folderName}`}>
          ▸ {folderName}
        </Link>
      )}
      <div className="mt-auto flex items-center gap-1.5 pt-2">
        <Button size="sm" variant="secondary" href={v.editId ? home : v.ready ? `/editor/${v.id}` : `/runs/${v.id}`} className="min-w-0 flex-1">
          {v.editId ? 'Open in Edit video' : v.ready ? 'Open editor' : 'Open'}
        </Button>
        {v.ready && (
          <IconButton
            size="sm"
            variant="secondary"
            label={v.outdated ? 'Download (exports it again first — it changed since)' : 'Download'}
            disabled={downloading}
            onClick={() => {
              setDownloading(true);
              void downloadVideo(v).finally(() => setDownloading(false));
            }}
          >
            {ICON.download}
          </IconButton>
        )}
        <Menu
          label="More"
          trigger={(p) => (
            <IconButton size="sm" variant="secondary" label={p.title} onClick={p.onClick} aria-expanded={p['aria-expanded']} aria-haspopup={p['aria-haspopup']}>
              {ICON.more}
            </IconButton>
          )}
          items={[
            v.editId ? null : { label: 'Video page', href: `/runs/${v.id}` },
            v.projectId ? { label: 'Plan (shots in detail)', href: `/social/${v.projectId}` } : null,
            v.exportUrl
              ? { label: v.outdated ? 'Watch the export (older cut)' : 'Watch the export', onSelect: () => window.open(v.exportUrl!, '_blank') }
              : null,
            'divider',
            remake ? { label: 'Remake for another product', href: remake } : v.editId ? null : { label: 'Remake (script videos: not yet)', disabled: true },
            v.projectId && v.ready
              ? tplState === 'done'
                ? { label: '✓ Template saved — open', href: `/templates?tab=video&focus=${save!.templateId}` }
                : v.templateBlocked && tplState !== 'saving'
                  ? {
                      label: (
                        <span className="block min-w-0">
                          <span className="block">☆ Save as template</span>
                          <span className="block text-caption font-normal text-ink-3">{v.templateBlocked}</span>
                        </span>
                      ),
                      disabled: true,
                    }
                  : { label: tplState === 'saving' ? 'Saving template…' : '☆ Save as template', disabled: tplState === 'saving', onSelect: () => setSaving(true) }
              : null,
            v.ready ? { label: v.shared ? 'Copy review link' : 'Share for review', onSelect: () => void shareLink([v.id]).then(() => router.refresh()) } : null,
            v.shared ? { label: 'Stop sharing', onSelect: () => void unshare() } : null,
            // Which of our channels it is meant for (caption, hashtags, time), and which it went out on: its views are followed from then on.
            { label: 'Channels…', onSelect: () => setTargeting(true) },
            v.ready ? { label: 'Mark as published…', onSelect: () => setPublishing(true) } : null,
            'divider',
            { label: v.folderId ? 'Move to another folder' : 'Move to folder', onSelect: onMove },
            { label: 'Rename', onSelect: () => setRenaming(true), disabled: !v.canChange },
            { label: 'Delete', danger: true, onSelect: () => void remove(), disabled: !v.canChange },
          ]}
        />
      </div>
      {renaming && <RenameDialog v={v} onClose={() => setRenaming(false)} />}
      {publishing && (
        <PublishDialog
          runId={v.id}
          name={v.name}
          // A channel it is tagged for and not posted on yet is the likely one.
          prefer={v.chips.filter((c) => c.status === 'planned').map((c) => c.channelId)}
          onClose={() => setPublishing(false)}
        />
      )}
      {targeting && <TargetsDialog runId={v.id} name={v.name} channels={channels} onClose={() => setTargeting(false)} />}
      {v.projectId && (
        <SaveTemplateDialog
          projectId={v.projectId}
          defaultName={v.name}
          open={saving}
          onClose={() => setSaving(false)}
          onStarted={(s) => {
            setSave(s);
            setTrack(true);
          }}
        />
      )}
    </LibraryCard>
  );
}

function RenameDialog({ v, onClose }: { v: VideoCard; onClose: () => void }) {
  const router = useRouter();
  const [name, setName] = useState(v.name);
  const [busy, setBusy] = useState(false);
  async function save() {
    setBusy(true);
    const res = await fetch(`/api/videos/${v.id}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name }) }).catch(
      () => null,
    );
    const j = res ? await res.json().catch(() => ({})) : {};
    setBusy(false);
    if (!res?.ok) return toast.error(j.error ?? 'Could not rename.');
    toast.success('Renamed.');
    onClose();
    router.refresh();
  }
  return (
    <Modal
      open
      onClose={onClose}
      title="Rename video"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" disabled={busy || !name.trim() || name.trim() === v.name} onClick={() => void save()}>
            {busy ? 'Saving…' : 'Rename'}
          </Button>
        </>
      }
    >
      <Field label="Name" hint="Used in the library, downloads and review links.">
        <Input data-autofocus value={name} onChange={(e) => setName(e.target.value)} maxLength={140} onKeyDown={(e) => e.key === 'Enter' && void save()} />
      </Field>
    </Modal>
  );
}

/** File videos in a folder (or take them out of any), making a new folder on the way if asked. */
function MoveDialog({ ids, current, folders, onClose }: { ids: string[]; current?: string | null; folders: FolderChoice[]; onClose: (done: boolean) => void }) {
  const router = useRouter();
  // '' = no folder; 'new' = a folder made here.
  const [pick, setPick] = useState<string>(current ?? (folders[0]?.id || 'new'));
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const n = ids.length;
  async function save() {
    setBusy(true);
    let folderId: string | null = pick || null;
    if (pick === 'new') {
      const res = await fetch('/api/folders', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name }) }).catch(() => null);
      const j = res ? await res.json().catch(() => ({})) : {};
      if (!res?.ok) {
        setBusy(false);
        return toast.error(j.error ?? 'Could not make the folder.');
      }
      folderId = j.folder.id;
    }
    const res = await fetch('/api/videos/folder', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ids, folderId }) }).catch(
      () => null,
    );
    const j = res ? await res.json().catch(() => ({})) : {};
    setBusy(false);
    if (!res?.ok) return toast.error(j.error ?? 'Could not move.');
    const what = n > 1 ? `${n} videos` : 'The video';
    toast(j.folder ? `${what} filed in ${j.folder.name}.` : `${what} taken out of the folder.`, {
      tone: 'success',
      action: j.folder ? { label: 'Open folder', onClick: () => router.push(`/videos?folder=${j.folder.id}`) } : undefined,
    });
    onClose(true);
    router.refresh();
  }
  const same = pick !== 'new' && current !== undefined && (pick || null) === current;
  return (
    <Modal
      open
      onClose={() => onClose(false)}
      title={n > 1 ? `Move ${n} videos to a folder` : 'Move to folder'}
      footer={
        <>
          <Button variant="ghost" onClick={() => onClose(false)}>
            Cancel
          </Button>
          <Button variant="primary" disabled={busy || same || (pick === 'new' && !name.trim())} onClick={() => void save()}>
            {busy ? 'Moving…' : pick === 'new' ? 'Make folder and move' : pick ? 'Move' : 'Take out of folder'}
          </Button>
        </>
      }
    >
      <div className="flex max-h-[50vh] flex-col gap-1 overflow-y-auto" role="radiogroup" aria-label="Folder">
        {folders.map((f) => (
          <label key={f.id} className="flex cursor-pointer items-center gap-2.5 rounded-control px-2 py-2 text-[14px] hover:bg-subtle">
            <input type="radio" name="folder" checked={pick === f.id} onChange={() => setPick(f.id)} className="accent-[var(--color-accent)]" />
            <span className="min-w-0 flex-1 truncate">{f.name}</span>
            {current === f.id && <span className="text-caption text-ink-3">now here</span>}
          </label>
        ))}
        <label className="flex cursor-pointer items-center gap-2.5 rounded-control px-2 py-2 text-[14px] hover:bg-subtle">
          <input type="radio" name="folder" checked={pick === 'new'} onChange={() => setPick('new')} className="accent-[var(--color-accent)]" />
          <span>New folder…</span>
        </label>
        {pick === 'new' && (
          <div className="px-2 pb-2 pl-8">
            <Input
              data-autofocus
              value={name}
              placeholder="Folder name"
              onChange={(e) => setName(e.target.value)}
              maxLength={80}
              onKeyDown={(e) => e.key === 'Enter' && name.trim() && void save()}
            />
          </div>
        )}
        {current !== null && (
          <label className="flex cursor-pointer items-center gap-2.5 rounded-control px-2 py-2 text-[14px] text-ink-2 hover:bg-subtle">
            <input type="radio" name="folder" checked={pick === ''} onChange={() => setPick('')} className="accent-[var(--color-accent)]" />
            <span>No folder (take out)</span>
          </label>
        )}
      </div>
    </Modal>
  );
}
