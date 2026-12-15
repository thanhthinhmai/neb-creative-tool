'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Badge, Button, Field, Input, Modal, Select, Spinner, Textarea, toast } from '@/components/ui';
import { PLATFORM_LABEL, type Platform } from '@/lib/channels/platform';
import { compact } from '@/lib/channels/format';
import { send } from './shared';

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

export const channelLabel = (c: Pick<OwnChannel, 'platform' | 'handle' | 'name'>) => `${PLATFORM_LABEL[c.platform]} · ${c.name || c.handle}`;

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
}: {
  channels: OwnChannel[] | null;
  value: string[];
  onChange: (ids: string[]) => void;
  /** Chips in a row (forms) rather than one per line. */
  compactList?: boolean;
  disabled?: boolean;
}) {
  if (channels === null)
    return (
      <p className="flex items-center gap-2 text-[13px] text-ink-3">
        <Spinner size={12} /> Loading channels…
      </p>
    );
  if (!channels.length) return <NoChannels />;
  const toggle = (id: string, on: boolean) => onChange(on ? [...value.filter((x) => x !== id), id] : value.filter((x) => x !== id));
  return (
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
export function TargetsDialog({ runId, name, channels: given, onClose }: { runId: string; name: string; channels?: OwnChannel[]; onClose: () => void }) {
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
    router.refresh();
  }

  const loading = channels === null || drafts === null;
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
  const n = runIds.length;
  const add = Object.keys(pick).filter((k) => pick[k] === 'add');
  const remove = Object.keys(pick).filter((k) => pick[k] === 'remove');
  async function save() {
    setBusy(true);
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
            {busy ? 'Tagging…' : 'Apply'}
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
