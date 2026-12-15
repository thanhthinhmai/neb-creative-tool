'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Badge, Button, Field, Input, Modal, Select, Spinner, Textarea, toast } from '@/components/ui';
import type { Platform } from '@/lib/channels/platform';
import { channelPickLabel, compact } from '@/lib/channels/format';
import { duplicateText, duplicateWarnings, type DupChannel, type TargetStatus } from '@/lib/channels/rules';
import { send } from './shared';

const dup = (c: Pick<OwnChannel, 'id' | 'platform' | 'handle'>): DupChannel => ({ id: c.id, platform: c.platform, label: c.handle });

/** The warnings of a video going on two of our channels of one platform: shown, never blocking. */
export function DuplicateNotes({ texts, className }: { texts: string[]; className?: string }) {
  const list = [...new Set(texts)];
  if (!list.length) return null;
  return (
    <div className={`rounded-control border border-warn-line bg-warn-soft px-3 py-2 text-[13px] text-warn ${className ?? ''}`} role="status">
      {list.map((t) => (
        <p key={t}>{t}</p>
      ))}
      <p className="mt-0.5 text-caption">Platforms may hold back a video posted twice. You can still go ahead.</p>
    </div>
  );
}

/** Warnings for ticking `picked` (in order) when the video is already on `existing`. */
export function pickWarnings(channels: OwnChannel[] | null, picked: string[], existing: { channelId: string; status: TargetStatus }[] = []): string[] {
  if (!channels) return [];
  const byId = new Map(channels.map((c) => [c.id, c]));
  const adding = picked.map((id) => byId.get(id)).filter((c): c is OwnChannel => Boolean(c)).map(dup);
  const have = existing.filter((e) => byId.has(e.channelId)).map((e) => ({ channel: dup(byId.get(e.channelId)!), status: e.status }));
  return duplicateWarnings(adding, have).map(duplicateText);
}

/**
 * Which of our channels a video is meant for (video_targets): the multi-select
 * of the creation forms, the Videos ⋯ › Channels… dialog (with caption,
 * hashtags and planned time per channel) and the bar's Tag channels.
 * Everyone sees all of our channels here; the ones they manage come first.
 */

export interface OwnChannel {
  id: string;
  platform: Platform;
  handle: string;
  name: string | null;
  /** The person looking manages it. */
  managed: boolean;
}

/** "TikTok · Shop VN (@shopvn)": the handle always shown, so same-name channels differ. */
export const channelLabel = (c: Pick<OwnChannel, 'platform' | 'handle' | 'name'>) => channelPickLabel(c);

/** Our channels for the pickers (GET /api/channels?for=tag); null while loading. */
export function useOwnChannels(initial?: OwnChannel[]): OwnChannel[] | null {
  const [list, setList] = useState<OwnChannel[] | null>(initial ?? null);
  useEffect(() => {
    if (initial) return;
    let alive = true;
    void fetch('/api/channels?for=tag', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : { channels: [] }))
      .then((j) => alive && setList(j.channels ?? []))
      .catch(() => alive && setList([]));
    return () => {
      alive = false;
    };
  }, [initial]);
  return list;
}

/** "Add your channel on Channels first": shown where a picker has nothing to list. */
function NoChannels() {
  return (
    <p className="text-[13px] text-ink-3">
      No channels of ours yet.{' '}
      <Link href="/channels" className="text-accent hover:underline">
        Add one on Channels
      </Link>{' '}
      to tag videos for it.
    </p>
  );
}

/** Tick the channels a video is meant for. */
export function ChannelMultiSelect({
  channels,
  value,
  onChange,
  compactList,
  disabled,
  existing,
}: {
  channels: OwnChannel[] | null;
  value: string[];
  onChange: (ids: string[]) => void;
  /** Chips in a row (forms) rather than one per line. */
  compactList?: boolean;
  disabled?: boolean;
  /** Where the video already is (tagged / posted): ticking another channel of that platform warns. */
  existing?: { channelId: string; status: TargetStatus }[];
}) {
  if (channels === null)
    return (
      <p className="flex items-center gap-2 text-[13px] text-ink-3">
        <Spinner size={12} /> Loading channels…
      </p>
    );
  if (!channels.length) return <NoChannels />;
  const toggle = (id: string, on: boolean) => onChange(on ? [...value.filter((x) => x !== id), id] : value.filter((x) => x !== id));
  const warnings = pickWarnings(channels, value, existing);
  return (
    <>
      <div className={compactList ? 'flex flex-wrap gap-2' : 'flex flex-col gap-1'} role="group" aria-label="Channels">
        {channels.map((c) => {
          const on = value.includes(c.id);
          return (
            <label
              key={c.id}
              className={
                compactList
                  ? `inline-flex cursor-pointer items-center gap-2 rounded-control border px-2.5 py-1.5 text-[13px] ${on ? 'border-accent bg-accent/5 text-ink' : 'border-line text-ink-2 hover:border-line-strong'}`
                  : 'flex cursor-pointer items-center gap-2.5 rounded-control px-2 py-1.5 text-[14px] hover:bg-subtle'
              }
              title={c.managed ? 'You manage this channel' : undefined}
            >
              <input type="checkbox" checked={on} disabled={disabled} onChange={(e) => toggle(c.id, e.target.checked)} className="size-4 accent-[var(--color-accent)]" />
              <span className="min-w-0 truncate">{channelLabel(c)}</span>
              {c.managed && <span className="text-caption text-ink-3">mine</span>}
            </label>
          );
        })}
      </div>
      <DuplicateNotes texts={warnings} className="mt-2" />
    </>
  );
}

// ── One video: Channels… ────────────────────────────────────────────────────

interface Target {
  id: string;
  channelId: string;
  caption: string | null;
  hashtags: string | null;
  plannedAt: string | null;
  status: 'planned' | 'published' | 'skipped';
  post: { url: string; views: number | null } | null;
}

/** ISO → the value a datetime-local input shows (local time). */
export function toLocalInput(iso: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}
/** A datetime-local value (local time) → ISO, or null when empty. */
export const fromLocalInput = (v: string): string | null => (v ? new Date(v).toISOString() : null);

type Draft = { on: boolean; caption: string; hashtags: string; plannedAt: string; status: Target['status'] | null; post: Target['post'] };

/**
 * Videos ⋯ › Channels…: tick the channels this video is meant for, each with
 * its caption, hashtags and planned date and time (what posting will need).
 * A channel it is already posted on stays ticked (unlink the post on the
 * channel page to change that).
 */
export function TargetsDialog({
  runId,
  name,
  channels: given,
  onClose,
  onSaved,
}: {
  runId: string;
  name: string;
  channels?: OwnChannel[];
  onClose: () => void;
  /** After a save (the run page reloads its list; other pages refresh). */
  onSaved?: () => void;
}) {
  const router = useRouter();
  const channels = useOwnChannels(given);
  const [drafts, setDrafts] = useState<Record<string, Draft> | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let alive = true;
    void fetch(`/api/video-targets?runId=${runId}`, { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : { targets: [] }))
      .then((j) => {
        if (!alive) return;
        const out: Record<string, Draft> = {};
        for (const t of (j.targets ?? []) as Target[])
          out[t.channelId] = { on: true, caption: t.caption ?? '', hashtags: t.hashtags ?? '', plannedAt: toLocalInput(t.plannedAt), status: t.status, post: t.post };
        setDrafts(out);
      })
      .catch(() => alive && setDrafts({}));
    return () => {
      alive = false;
    };
  }, [runId]);

  const set = (id: string, patch: Partial<Draft>) =>
    setDrafts((cur) => ({ ...cur, [id]: { ...(cur?.[id] ?? { on: false, caption: '', hashtags: '', plannedAt: '', status: null, post: null }), ...patch } }));

  async function save() {
    if (!drafts) return;
    setBusy(true);
    const targets = Object.entries(drafts)
      .filter(([, d]) => d.on)
      .map(([channelId, d]) => ({ channelId, caption: d.caption, hashtags: d.hashtags, plannedAt: fromLocalInput(d.plannedAt) }));
    const { ok, j } = await send('/api/video-targets', 'PUT', { runId, targets });
    setBusy(false);
    if (!ok) return toast.error(String(j.error ?? 'Could not save.'));
    const kept = Array.isArray(j.kept) ? j.kept.length : 0;
    toast.success(kept ? `Saved. ${kept} channel${kept === 1 ? '' : 's'} it is already posted on stayed.` : 'Saved.');
    onClose();
    onSaved?.();
    router.refresh();
  }

  const loading = channels === null || drafts === null;
  // Ticking a channel of a platform it is already on (or two new ones of one platform): warned, never refused.
  const warnings = drafts
    ? pickWarnings(
        channels,
        Object.entries(drafts)
          .filter(([, d]) => d.on && !d.status)
          .map(([id]) => id),
        Object.entries(drafts)
          .filter(([, d]) => d.on && d.status)
          .map(([channelId, d]) => ({ channelId, status: d.status! })),
      )
    : [];
  return (
    <Modal
      open
      onClose={onClose}
      width={620}
      title="Channels"
      description={`Which of our channels "${name}" is meant for, and what its post will say.`}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" disabled={busy || loading || !channels?.length} onClick={() => void save()}>
            {busy ? 'Saving…' : 'Save'}
          </Button>
        </>
      }
    >
      {loading ? (
        <p className="flex items-center gap-2 text-secondary text-ink-3">
          <Spinner size={14} /> Loading…
        </p>
      ) : !channels!.length ? (
        <NoChannels />
      ) : (
        <div className="flex max-h-[60vh] flex-col gap-2 overflow-y-auto pr-1">
          {channels!.map((c) => {
            const d = drafts![c.id];
            const posted = d?.status === 'published';
            return (
              <div key={c.id} className={`rounded-control border p-2.5 ${d?.on ? 'border-line-strong' : 'border-line'}`}>
                <label className="flex cursor-pointer items-center gap-2.5 text-[14px]">
                  <input
                    type="checkbox"
                    checked={Boolean(d?.on)}
                    disabled={posted}
                    onChange={(e) => set(c.id, { on: e.target.checked })}
                    className="size-4 accent-[var(--color-accent)]"
                  />
                  <span className="min-w-0 flex-1 truncate">{channelLabel(c)}</span>
                  {c.managed && <span className="text-caption text-ink-3">mine</span>}
                  {d?.status === 'published' && <Badge tone="success">Posted{d.post?.views != null ? ` · ${compact(d.post.views)} views` : ''}</Badge>}
                  {d?.status === 'planned' && <Badge tone="accent">To post</Badge>}
                  {d?.status === 'skipped' && <Badge>Skipped</Badge>}
                </label>
                {d?.on && (
                  <div className="mt-2.5 space-y-2 pl-6">
                    <Textarea rows={2} value={d.caption} onChange={(e) => set(c.id, { caption: e.target.value })} maxLength={2200} placeholder="Caption" aria-label="Caption" />
                    <div className="grid gap-2 sm:grid-cols-[1fr_220px]">
                      <Input value={d.hashtags} onChange={(e) => set(c.id, { hashtags: e.target.value })} placeholder="#hashtags" aria-label="Hashtags" />
                      <Input type="datetime-local" value={d.plannedAt} onChange={(e) => set(c.id, { plannedAt: e.target.value })} aria-label="Planned date and time" />
                    </div>
                  </div>
                )}
              </div>
            );
          })}
          <DuplicateNotes texts={warnings} />
          <p className="text-caption text-ink-3">Nothing is posted by the app: this is the plan. When it goes out, use Mark as published… (or Mark as posted… on the channel page).</p>
        </div>
      )}
    </Modal>
  );
}

// ── Several videos: Tag channels ────────────────────────────────────────────

/** The bar's Tag channels: add the ticked videos to channels, or take them off. */
export function TagChannelsDialog({ runIds, channels: given, onClose }: { runIds: string[]; channels?: OwnChannel[]; onClose: (done: boolean) => void }) {
  const router = useRouter();
  const channels = useOwnChannels(given);
  // channel id → 'add' | 'remove' (absent = left as it is)
  const [pick, setPick] = useState<Record<string, 'add' | 'remove'>>({});
  const [busy, setBusy] = useState(false);
  // The duplicate warnings shown for this pick: Apply again goes ahead.
  const [warned, setWarned] = useState<{ key: string; texts: string[] } | null>(null);
  const n = runIds.length;
  const add = Object.keys(pick).filter((k) => pick[k] === 'add');
  const remove = Object.keys(pick).filter((k) => pick[k] === 'remove');
  const pickKey = JSON.stringify([add, remove]);
  const shownWarnings = warned?.key === pickKey ? warned.texts : [];
  async function save() {
    setBusy(true);
    // First: would any of them be on two of our channels of one platform? Warned once, never refused.
    if (add.length && warned?.key !== pickKey) {
      const dry = await send('/api/video-targets', 'POST', { runIds, add, remove, dryRun: true });
      const dups = dry.ok && Array.isArray(dry.j.duplicates) ? (dry.j.duplicates as { runId: string; text: string }[]) : [];
      // One line per warning, saying how many of the picked videos it is about ("This video…" alone reads as one of them).
      const texts = [...new Set(dups.map((d) => d.text))].map((t) => {
        if (n === 1) return t;
        const k = new Set(dups.filter((d) => d.text === t).map((d) => d.runId)).size;
        return t.replace(/^This video is/, k === 1 ? `1 of these ${n} videos is` : `${k} of these ${n} videos are`);
      });
      if (texts.length) {
        setBusy(false);
        setWarned({ key: pickKey, texts });
        return;
      }
    }
    const { ok, j } = await send('/api/video-targets', 'POST', { runIds, add, remove });
    setBusy(false);
    if (!ok) return toast.error(String(j.error ?? 'Could not tag.'));
    const parts = [Number(j.added) ? `${j.added} tag${Number(j.added) === 1 ? '' : 's'} added` : null, Number(j.removed) ? `${j.removed} removed` : null, Number(j.kept) ? `${j.kept} kept (already posted)` : null].filter(Boolean);
    toast.success(parts.length ? `${parts.join(', ')}.` : 'Nothing to change: they were tagged that way already.');
    onClose(true);
    router.refresh();
  }
  return (
    <Modal
      open
      onClose={() => onClose(false)}
      title={`Tag ${n} video${n === 1 ? '' : 's'} with channels`}
      description="Add them to the channels they are meant for, or take them off. Caption, hashtags and time are set per video (⋯ › Channels…)."
      footer={
        <>
          <Button variant="ghost" onClick={() => onClose(false)}>
            Cancel
          </Button>
          <Button variant="primary" disabled={busy || (!add.length && !remove.length)} onClick={() => void save()}>
            {busy ? 'Tagging…' : shownWarnings.length ? 'Tag anyway' : 'Apply'}
          </Button>
        </>
      }
    >
      {channels === null ? (
        <p className="flex items-center gap-2 text-secondary text-ink-3">
          <Spinner size={14} /> Loading channels…
        </p>
      ) : !channels.length ? (
        <NoChannels />
      ) : (
        <div className="flex max-h-[50vh] flex-col gap-1 overflow-y-auto">
          {channels.map((c) => (
            <div key={c.id} className="flex items-center gap-2.5 rounded-control px-2 py-1.5 text-[14px] hover:bg-subtle">
              <span className="min-w-0 flex-1 truncate">
                {channelLabel(c)}
                {c.managed && <span className="ml-2 text-caption text-ink-3">mine</span>}
              </span>
              <div className="w-40">
                <Select
                  controlSize="sm"
                  aria-label={`What to do with ${channelLabel(c)}`}
                  value={pick[c.id] ?? ''}
                  onChange={(e) =>
                    setPick((cur) => {
                      const next = { ...cur };
                      if (e.target.value === 'add' || e.target.value === 'remove') next[c.id] = e.target.value;
                      else delete next[c.id];
                      return next;
                    })
                  }
                >
                  <option value="">Leave as is</option>
                  <option value="add">Tag</option>
                  <option value="remove">Untag</option>
                </Select>
              </div>
            </div>
          ))}
          <DuplicateNotes texts={shownWarnings} className="mt-2" />
        </div>
      )}
    </Modal>
  );
}

/** A form's Channels field: the multi-select with its hint. */
export function ChannelsField({ value, onChange, hint }: { value: string[]; onChange: (ids: string[]) => void; hint?: string }) {
  const channels = useOwnChannels();
  return (
    <Field label="Channels" hint={hint ?? 'Which of our channels it is meant for. Optional; change it later from the video’s ⋯ menu.'}>
      <ChannelMultiSelect channels={channels} value={value} onChange={onChange} compactList />
    </Field>
  );
}

/**
 * The Channels field of a project already made (/create, before its run): reads
 * the project's tags and saves each change at once (they move to the run when it is made).
 */
export function ProjectChannelsField({ projectId, disabled }: { projectId: string; disabled?: boolean }) {
  const channels = useOwnChannels();
  const [value, setValue] = useState<string[] | null>(null);
  useEffect(() => {
    let alive = true;
    void fetch(`/api/video-targets?projectId=${projectId}`, { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : { targets: [] }))
      .then((j) => alive && setValue(((j.targets ?? []) as Target[]).map((t) => t.channelId)))
      .catch(() => alive && setValue([]));
    return () => {
      alive = false;
    };
  }, [projectId]);
  async function change(ids: string[]) {
    const before = value;
    setValue(ids);
    const { ok, j } = await send('/api/video-targets', 'PUT', { projectId, targets: ids.map((channelId) => ({ channelId })) });
    if (!ok) {
      setValue(before);
      toast.error(String(j.error ?? 'Could not save the channels.'));
    }
  }
  return (
    <Field label="Channels" hint="Which of our channels it is meant for. Optional; change it later from the video’s ⋯ menu.">
      <ChannelMultiSelect channels={value === null ? null : channels} value={value ?? []} onChange={(ids) => void change(ids)} compactList disabled={disabled} />
    </Field>
  );
}
