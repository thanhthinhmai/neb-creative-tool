'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Badge, Button, Field, Input, Modal, Textarea, toast } from '@/components/ui';
import type { ToPostItem } from '@/lib/channels/targets';
import { PublishDialog } from './PublishDialog';
import { fromLocalInput, toLocalInput } from './ChannelPicker';
import { send } from './shared';

const when = (iso: string) => new Date(iso).toLocaleString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

/**
 * One of our channels' "To post" list: the videos tagged to it and not posted
 * yet, soonest first, with their caption and hashtags to copy. Mark as posted…
 * files the post (its link) and the tag becomes posted; Skip takes it off the list.
 * A draft that failed before it was made stays, muted, as "Failed — not made"
 * (not counted as waiting, never overdue) so it can be skipped or reopened.
 */
export function ToPostList({ channelId, channelName, items }: { channelId: string; channelName: string; items: ToPostItem[] }) {
  const [showSkipped, setShowSkipped] = useState(false);
  // When the page was opened: what is planned before it is overdue.
  const [now] = useState(() => Date.now());
  const planned = items.filter((i) => i.status === 'planned');
  const waiting = planned.filter((i) => !i.failed);
  const skipped = items.filter((i) => i.status === 'skipped');
  const shown = showSkipped ? items : planned;
  return (
    <section className="mb-6">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-subsection text-ink">
          To post <span className="font-normal text-ink-3">· {waiting.length}</span>
        </h2>
        {skipped.length > 0 && (
          <Button size="sm" variant="ghost" onClick={() => setShowSkipped((s) => !s)}>
            {showSkipped ? 'Hide skipped' : `Show skipped (${skipped.length})`}
          </Button>
        )}
      </div>
      {shown.length === 0 ? (
        <p className="rounded-card border border-dashed border-line px-4 py-3 text-[13.5px] text-ink-3">
          Nothing waiting. Tag a video for this channel from Videos (⋯ › Channels…, or tick several and Tag channels), or pick it in the Channels field when you make one.
        </p>
      ) : (
        <div className="divide-y divide-line rounded-card border border-line bg-surface">
          {shown.map((i) => (
            <Row key={i.id} item={i} channelId={channelId} channelName={channelName} now={now} />
          ))}
        </div>
      )}
    </section>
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

function Row({ item: i, channelId, channelName, now }: { item: ToPostItem; channelId: string; channelName: string; now: number }) {
  const router = useRouter();
  const [posting, setPosting] = useState(false);
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const name = i.run?.name ?? i.project?.name ?? 'Video';
  async function setStatus(status: 'planned' | 'skipped') {
    setBusy(true);
    const { ok, j } = await send(`/api/video-targets/${i.id}`, 'PATCH', { status });
    setBusy(false);
    if (!ok) return toast.error(String(j.error ?? 'Could not change it.'));
    toast.success(status === 'skipped' ? 'Skipped: off the To post list.' : 'Back on the To post list.');
    router.refresh();
  }
  const overdue = i.status === 'planned' && !i.failed && i.plannedAt && new Date(i.plannedAt).getTime() < now;
  return (
    <div className={`flex flex-wrap items-start gap-3 px-4 py-3 ${i.status === 'skipped' || i.failed ? 'opacity-60' : ''}`}>
      <span className="block h-16 w-12 shrink-0 overflow-hidden rounded-md bg-subtle">
        {i.run?.frame && (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={i.run.frame} alt="" className="h-full w-full object-cover" />
        )}
      </span>
      <div className="min-w-0 flex-1 basis-64">
        <div className="flex flex-wrap items-center gap-1.5">
          {i.run ? (
            <Link href={`/runs/${i.run.id}`} className="truncate text-[14px] font-medium text-ink hover:underline" title={name}>
              {name}
            </Link>
          ) : (
            <Link href={`/create?project=${i.project?.id}`} className="truncate text-[14px] font-medium text-ink hover:underline" title={name}>
              {name}
            </Link>
          )}
          {!i.run && (i.failed ? <Badge>Failed — not made</Badge> : <Badge>Not made yet</Badge>)}
          {i.run && i.run.status !== 'ready' && <Badge tone="warn">Not ready yet</Badge>}
          {i.status === 'skipped' && <Badge>Skipped</Badge>}
        </div>
        <p className={`text-caption ${overdue ? 'text-warn' : 'text-ink-3'}`} suppressHydrationWarning>
          {i.plannedAt ? `${overdue ? 'Was planned for' : 'Planned for'} ${when(i.plannedAt)}` : 'No time planned'}
        </p>
        {i.alsoOn.length > 0 && (
          <p className="text-caption text-warn" title="The same video on another of our channels of this platform">
            also on {i.alsoOn.map((a) => `${a.label}${a.status === 'published' ? ' (posted)' : ' (to post)'}`).join(', ')}
          </p>
        )}
        {i.caption && <p className="mt-1 line-clamp-3 whitespace-pre-line break-words text-[13.5px] text-ink-2">{i.caption}</p>}
        {i.hashtags && <p className="mt-0.5 break-words text-[13px] text-accent">{i.hashtags}</p>}
        <div className="mt-1 flex flex-wrap gap-1">
          {i.caption && <CopyButton text={i.caption} what="Caption" />}
          {i.hashtags && <CopyButton text={i.hashtags} what="Hashtags" />}
          {i.caption && i.hashtags && <CopyButton text={`${i.caption}\n\n${i.hashtags}`} what="Both" />}
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        {i.status === 'planned' ? (
          <>
            {!i.failed && (
              <Button size="sm" variant="primary" disabled={!i.run || busy} title={i.run ? undefined : 'The video is not made yet'} onClick={() => setPosting(true)}>
                Mark as posted…
              </Button>
            )}
            <Button size="sm" variant="secondary" disabled={busy} onClick={() => setEditing(true)}>
              Edit
            </Button>
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => void setStatus('skipped')}>
              Skip
            </Button>
          </>
        ) : (
          <Button size="sm" variant="secondary" disabled={busy} onClick={() => void setStatus('planned')}>
            Put back to post
          </Button>
        )}
      </div>
      {posting && i.run && (
        <PublishDialog runId={i.run.id} name={name} channelId={channelId} title="Mark as posted" onClose={() => setPosting(false)} />
      )}
      {editing && <EditTargetDialog item={i} channelName={channelName} onClose={() => setEditing(false)} />}
    </div>
  );
}

/** Caption, hashtags and planned time of one video on this channel. */
function EditTargetDialog({ item, channelName, onClose }: { item: ToPostItem; channelName: string; onClose: () => void }) {
  const router = useRouter();
  const [caption, setCaption] = useState(item.caption ?? '');
  const [hashtags, setHashtags] = useState(item.hashtags ?? '');
  const [at, setAt] = useState(toLocalInput(item.plannedAt));
  const [busy, setBusy] = useState(false);
  async function save() {
    setBusy(true);
    const { ok, j } = await send(`/api/video-targets/${item.id}`, 'PATCH', { caption, hashtags, plannedAt: fromLocalInput(at) });
    setBusy(false);
    if (!ok) return toast.error(String(j.error ?? 'Could not save.'));
    toast.success('Saved.');
    onClose();
    router.refresh();
  }
  return (
    <Modal
      open
      onClose={onClose}
      title="Caption and time"
      description={`${item.run?.name ?? item.project?.name ?? 'Video'} on ${channelName}`}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" disabled={busy} onClick={() => void save()}>
            {busy ? 'Saving…' : 'Save'}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <Field label="Caption">
          <Textarea data-autofocus rows={4} value={caption} onChange={(e) => setCaption(e.target.value)} maxLength={2200} />
        </Field>
        <Field label="Hashtags" hint="Separated by spaces; the # is added where missing.">
          <Input value={hashtags} onChange={(e) => setHashtags(e.target.value)} placeholder="#summer #linen" />
        </Field>
        <Field label="Planned date and time">
          <Input type="datetime-local" value={at} onChange={(e) => setAt(e.target.value)} />
        </Field>
      </div>
    </Modal>
  );
}
