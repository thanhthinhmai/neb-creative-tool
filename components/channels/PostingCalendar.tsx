'use client';

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { Badge, Button, Checkbox, Empty, Field, Input, Segmented, Select, Spinner, toast } from '@/components/ui';
import type { Platform } from '@/lib/channels/platform';
import { channelName, channelPickLabel, compact } from '@/lib/channels/format';
import { byDay, channelColour, dayKey, shiftAnchor, viewDays, viewRange, viewTitle, type CalendarView } from '@/lib/channels/calendar';
import type { CalendarItem } from '@/lib/channels/targets';
import type { TargetStatus } from '@/lib/channels/rules';
import { fromLocalInput, toLocalInput } from './ChannelPicker';
import { PublishDialog } from './PublishDialog';
import { send } from './shared';

interface CalChannel {
  id: string;
  platform: Platform;
  handle: string;
  name: string | null;
  managed: boolean;
  colour: number;
}

interface Data {
  channels: CalChannel[];
  items: CalendarItem[];
  unscheduled: CalendarItem[];
}

const STATUS: Record<TargetStatus, string> = { planned: 'to post', published: 'posted', skipped: 'skipped' };
const time = (iso: string) => new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
/** A tag still to post whose video failed or was cancelled: not something to post. */
const broken = (i: CalendarItem) => i.status === 'planned' && (i.run?.status === 'failed' || i.run?.status === 'cancelled');
const statusOf = (i: CalendarItem) => (broken(i) ? `video ${i.run?.status === 'cancelled' ? 'cancelled' : 'failed'}` : STATUS[i.status]);
const nameOf = (i: CalendarItem) => i.run?.name ?? i.project?.name ?? 'Video';
const chName = (c: CalChannel) => channelPickLabel(c);

/**
 * /channels/calendar: our channels' tags by planned time, a week (default) or a
 * month at once, each channel in its colour; filter by channel or My channels.
 * Click an item: the side panel with caption and hashtags to copy, Mark as
 * posted…, Skip, and its planned time to change. Tags to post with no time are
 * listed under Unscheduled. A member sees the channels they manage only.
 */
export function PostingCalendar({ initialView = 'week' }: { initialView?: CalendarView }) {
  const [view, setView] = useState<CalendarView>(initialView);
  const [anchor, setAnchor] = useState(() => new Date());
  const [channelId, setChannelId] = useState('');
  const [mine, setMine] = useState(false);
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  const reload = () => setVersion((v) => v + 1);

  const { from, to } = useMemo(() => viewRange(view, anchor), [view, anchor]);
  useEffect(() => {
    let alive = true;
    const q = new URLSearchParams({ from: from.toISOString(), to: to.toISOString() });
    if (channelId) q.set('channelId', channelId);
    if (mine) q.set('mine', '1');
    void fetch(`/api/video-targets/calendar?${q}`, { cache: 'no-store' })
      .then(async (r) => {
        const j = await r.json().catch(() => ({}));
        if (!alive) return;
        if (!r.ok) setError(String(j.error ?? 'Could not load the calendar.'));
        else {
          setError(null);
          setData(j as Data);
        }
      })
      .catch(() => alive && setError('Could not load the calendar.'));
    return () => {
      alive = false;
    };
  }, [from, to, channelId, mine, version]);

  const channels = data?.channels ?? [];
  const chOf = (id: string) => channels.find((c) => c.id === id);
  const days = viewDays(view, anchor);
  const grouped = byDay(data?.items ?? []);
  const all = [...(data?.items ?? []), ...(data?.unscheduled ?? [])];
  const current = all.find((i) => i.id === selected) ?? null;
  const todayKey = dayKey(new Date());
  const shownChannels = channels.filter((c) => (!mine || c.managed) && (!channelId || c.id === channelId));
  // "My channels" only for someone who manages a channel (as on Videos).
  const managesAny = channels.some((c) => c.managed);

  return (
    <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_340px]">
      <div className="min-w-0">
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <Segmented
            size="sm"
            value={view}
            onChange={setView}
            options={[
              { id: 'week', label: 'Week' },
              { id: 'month', label: 'Month' },
            ]}
          />
          <Button size="sm" variant="secondary" onClick={() => setAnchor((a) => shiftAnchor(view, a, -1))} aria-label={`Previous ${view}`}>
            ‹
          </Button>
          <Button size="sm" variant="secondary" onClick={() => setAnchor(new Date())}>
            Today
          </Button>
          <Button size="sm" variant="secondary" onClick={() => setAnchor((a) => shiftAnchor(view, a, 1))} aria-label={`Next ${view}`}>
            ›
          </Button>
          <h2 className="ml-1 text-subsection text-ink" suppressHydrationWarning>
            {viewTitle(view, anchor)}
          </h2>
          <div className="ml-auto flex flex-wrap items-center gap-3">
            <Select controlSize="sm" value={channelId} onChange={(e) => setChannelId(e.target.value)} aria-label="Channel" className="w-56">
              <option value="">All channels</option>
              {channels.map((c) => (
                <option key={c.id} value={c.id}>
                  {chName(c)}
                </option>
              ))}
            </Select>
            {(managesAny || mine) && (
              <Checkbox label={<span className="text-[13.5px]">My channels</span>} checked={mine} onChange={(e) => setMine(e.target.checked)} />
            )}
          </div>
        </div>

        {/* Legend: each channel's colour, named (the colour never stands alone). */}
        {shownChannels.length > 0 && (
          <div className="mb-3 flex flex-wrap gap-x-4 gap-y-1 text-caption text-ink-2">
            {shownChannels.map((c) => (
              <span key={c.id} className="inline-flex items-center gap-1.5">
                <span className="size-2.5 rounded-full" style={{ background: channelColour(c.colour) }} aria-hidden />
                {chName(c)}
                {c.managed && <span className="text-ink-3">· mine</span>}
              </span>
            ))}
          </div>
        )}

        {error ? (
          <p className="rounded-card border border-danger-line bg-danger-soft px-4 py-3 text-[13.5px] text-danger">{error}</p>
        ) : !data ? (
          <p className="flex items-center gap-2 text-secondary text-ink-3">
            <Spinner size={14} /> Loading…
          </p>
        ) : !channels.length ? (
          <Empty title="No channels to plan for">
            The calendar shows the videos tagged to our channels.{' '}
            <Link href="/channels" className="text-accent hover:underline">
              Add a channel
            </Link>{' '}
            (a member sees the channels they manage).
          </Empty>
        ) : (
          <div className="overflow-x-auto rounded-card border border-line bg-surface">
            <div className="grid min-w-[760px] grid-cols-7 border-b border-line text-caption text-ink-3">
              {days.slice(0, 7).map((d) => (
                <div key={d.toISOString()} className="px-2 py-1.5 font-medium">
                  {d.toLocaleDateString('en-GB', { weekday: 'short' })}
                  {view === 'week' && ` ${d.getDate()}`}
                </div>
              ))}
            </div>
            <div className="grid min-w-[760px] grid-cols-7">
              {days.map((d) => {
                const k = dayKey(d);
                const list = grouped.get(k) ?? [];
                const outside = view === 'month' && d.getMonth() !== anchor.getMonth();
                const max = view === 'month' ? 3 : 50;
                return (
                  <div key={k} className={`min-w-0 border-b border-r border-line p-1.5 ${view === 'week' ? 'min-h-[360px]' : 'min-h-[110px]'} ${outside ? 'bg-subtle' : ''}`}>
                    {view === 'month' && <p className={`mb-1 text-caption ${k === todayKey ? 'font-semibold text-accent' : outside ? 'text-ink-4' : 'text-ink-3'}`}>{d.getDate()}</p>}
                    {view === 'week' && k === todayKey && <p className="mb-1 text-caption font-semibold text-accent">Today</p>}
                    <div className="flex flex-col gap-1">
                      {list.slice(0, max).map((i) => (
                        <ItemChip key={i.id} item={i} channel={chOf(i.channelId)} compactRow={view === 'month'} active={selected === i.id} onClick={() => setSelected(i.id)} />
                      ))}
                      {list.length > max && (
                        <button type="button" className="text-left text-caption text-ink-3 hover:text-ink" onClick={() => {
                            setView('week');
                            setAnchor(d);
                          }}>
                          +{list.length - max} more
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {data && data.unscheduled.length > 0 && (
          <section className="mt-5">
            <h3 className="mb-2 text-subsection text-ink">
              Unscheduled <span className="font-normal text-ink-3">· {data.unscheduled.length} to post with no time</span>
            </h3>
            <div className="grid gap-1.5 sm:grid-cols-2 xl:grid-cols-3">
              {data.unscheduled.map((i) => (
                <ItemChip key={i.id} item={i} channel={chOf(i.channelId)} active={selected === i.id} onClick={() => setSelected(i.id)} />
              ))}
            </div>
          </section>
        )}
      </div>

      <aside className="lg:sticky lg:top-4 lg:self-start">
        {current ? (
          <SidePanel key={current.id + current.status + (current.plannedAt ?? '')} item={current} channel={chOf(current.channelId)} onChanged={reload} onClose={() => setSelected(null)} />
        ) : (
          <div className="rounded-card border border-dashed border-line px-4 py-6 text-center text-[13.5px] text-ink-3">
            Click a video to see its caption and hashtags, mark it as posted, skip it or move its time.
          </div>
        )}
      </aside>
    </div>
  );
}

function ItemChip({ item: i, channel, compactRow, active, onClick }: { item: CalendarItem; channel?: CalChannel; compactRow?: boolean; active: boolean; onClick: () => void }) {
  const colour = channel ? channelColour(channel.colour) : '#a3a3ab';
  const label = `${i.plannedAt ? `${time(i.plannedAt)} · ` : ''}${nameOf(i)} — ${channel ? chName(channel) : 'channel'} · ${statusOf(i)}`;
  return (
    <button
      type="button"
      onClick={onClick}
      title={label}
      aria-label={label}
      aria-pressed={active}
      className={`w-full min-w-0 rounded-md border border-l-[3px] bg-surface px-1.5 py-1 text-left transition-colors hover:bg-subtle ${active ? 'border-accent ring-1 ring-accent' : 'border-line'} ${i.status === 'skipped' ? 'opacity-55' : ''} ${broken(i) ? 'border-dashed' : ''}`}
      style={{ borderLeftColor: colour }}
      suppressHydrationWarning
    >
      <span className="flex min-w-0 items-center gap-1 text-[12.5px] text-ink">
        {i.plannedAt && <span className="shrink-0 tabular-nums text-ink-3">{time(i.plannedAt)}</span>}
        <span className={`min-w-0 truncate ${i.status === 'published' ? 'line-through decoration-ink-4' : ''}`}>{nameOf(i)}</span>
      </span>
      {!compactRow && (
        <span className="block truncate text-caption text-ink-3">
          {channel ? channelName(channel) : ''} · <span className={broken(i) ? 'text-danger' : undefined}>{statusOf(i)}</span>
          {i.status === 'published' && i.post?.views != null ? ` · ${compact(i.post.views)} views` : ''}
        </span>
      )}
    </button>
  );
}

function CopyButton({ text, what }: { text: string; what: string }) {
  return (
    <Button
      size="sm"
      variant="ghost"
      onClick={() =>
        void navigator.clipboard
          ?.writeText(text)
          .then(() => toast.success(`${what} copied.`))
          .catch(() => toast.error('Could not copy.'))
      }
    >
      Copy {what.toLowerCase()}
    </Button>
  );
}

/** The clicked tag: what to post, and what to do with it. */
function SidePanel({ item: i, channel, onChanged, onClose }: { item: CalendarItem; channel?: CalChannel; onChanged: () => void; onClose: () => void }) {
  const [at, setAt] = useState(toLocalInput(i.plannedAt));
  const [busy, setBusy] = useState(false);
  const [posting, setPosting] = useState(false);
  const name = nameOf(i);
  async function patch(body: Record<string, unknown>, done: string) {
    setBusy(true);
    const { ok, j } = await send(`/api/video-targets/${i.id}`, 'PATCH', body);
    setBusy(false);
    if (!ok) return toast.error(String(j.error ?? 'Could not change it.'));
    toast.success(done);
    onChanged();
  }
  return (
    <div className="rounded-card border border-line bg-surface p-4">
      <div className="mb-3 flex items-start gap-3">
        {i.run?.frame && (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={i.run.frame} alt="" className="h-20 w-14 shrink-0 rounded-md bg-subtle object-cover" />
        )}
        <div className="min-w-0 flex-1">
          {i.run ? (
            <Link href={`/runs/${i.run.id}`} className="line-clamp-2 text-[15px] font-medium text-ink hover:underline">
              {name}
            </Link>
          ) : (
            <Link href={`/create?project=${i.project?.id}`} className="line-clamp-2 text-[15px] font-medium text-ink hover:underline">
              {name}
            </Link>
          )}
          {channel && (
            <p className="mt-0.5 flex items-center gap-1.5 text-caption text-ink-2">
              <span className="size-2 rounded-full" style={{ background: channelColour(channel.colour) }} aria-hidden />
              <Link href={`/channels/${channel.id}`} className="hover:underline">
                {chName(channel)}
              </Link>
            </p>
          )}
          <div className="mt-1 flex flex-wrap gap-1">
            {i.status === 'planned' && !broken(i) && <Badge tone="accent">To post</Badge>}
            {broken(i) && <Badge tone="danger">{i.run?.status === 'cancelled' ? 'Video cancelled' : 'Video failed'}: make it again or Skip</Badge>}
            {i.status === 'published' && <Badge tone="success">Posted{i.post?.views != null ? ` · ${compact(i.post.views)} views` : ''}</Badge>}
            {i.status === 'skipped' && <Badge>Skipped</Badge>}
            {!i.run && <Badge>Not made yet</Badge>}
            {i.run && i.run.status !== 'ready' && !broken(i) && <Badge tone="warn">Not ready yet</Badge>}
          </div>
        </div>
        <Button size="sm" variant="ghost" onClick={onClose} aria-label="Close">
          ✕
        </Button>
      </div>

      <div className="space-y-3">
        <div>
          <p className="text-caption text-ink-3">Caption</p>
          <p className="whitespace-pre-line break-words text-[13.5px] text-ink-2">{i.caption || '—'}</p>
          {i.hashtags && <p className="mt-0.5 break-words text-[13px] text-accent">{i.hashtags}</p>}
          <div className="mt-1 flex flex-wrap gap-1">
            {i.caption && <CopyButton text={i.caption} what="Caption" />}
            {i.hashtags && <CopyButton text={i.hashtags} what="Hashtags" />}
            {i.caption && i.hashtags && <CopyButton text={`${i.caption}\n\n${i.hashtags}`} what="Both" />}
          </div>
        </div>

        {i.status !== 'published' && (
          <Field label="Planned date and time">
            <div className="flex gap-2">
              <Input type="datetime-local" controlSize="sm" value={at} onChange={(e) => setAt(e.target.value)} />
              <Button size="sm" variant="secondary" disabled={busy || at === toLocalInput(i.plannedAt)} onClick={() => void patch({ plannedAt: fromLocalInput(at) }, at ? 'Time changed.' : 'Time cleared: it is under Unscheduled now.')}>
                Save
              </Button>
            </div>
          </Field>
        )}

        <div className="flex flex-wrap gap-1.5 border-t border-line pt-3">
          {i.status === 'planned' && (
            <>
              <Button size="sm" variant="primary" disabled={!i.run || busy} title={i.run ? undefined : 'The video is not made yet'} onClick={() => setPosting(true)}>
                Mark as posted…
              </Button>
              <Button size="sm" variant="ghost" disabled={busy} onClick={() => void patch({ status: 'skipped' }, 'Skipped.')}>
                Skip
              </Button>
            </>
          )}
          {i.status === 'skipped' && (
            <Button size="sm" variant="secondary" disabled={busy} onClick={() => void patch({ status: 'planned' }, 'Back on the list to post.')}>
              Put back to post
            </Button>
          )}
          {i.status === 'published' && i.post && (
            <Button size="sm" variant="secondary" href={i.post.url} external>
              Open the post ↗
            </Button>
          )}
        </div>
      </div>
      {posting && i.run && (
        <PublishDialog
          runId={i.run.id}
          name={name}
          channelId={i.channelId}
          title="Mark as posted"
          onClose={() => {
            setPosting(false);
            onChanged();
          }}
        />
      )}
    </div>
  );
}
