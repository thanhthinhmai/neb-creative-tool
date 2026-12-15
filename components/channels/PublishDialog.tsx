'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Button, Field, Input, Modal, Select, Spinner, toast } from '@/components/ui';
import { PLATFORM_LABEL, videoIdFromUrl, type Platform } from '@/lib/channels/platform';
import { send } from './shared';

interface OwnChannel {
  id: string;
  platform: Platform;
  handle: string;
  name: string | null;
}

// Not a number ("25k"): sent as typed, so the server says so instead of JSON turning NaN into null (a cleared number).
const numOrNull = (s: string) => {
  if (s.trim() === '') return null;
  const n = Number(s.replace(/[,\s]/g, ''));
  return Number.isFinite(n) ? n : s.trim();
};

/**
 * "Mark as published…" (Videos ⋯): which of our channels an app video went out
 * on, and the post's link. The post joins that channel's list, linked to the
 * video, so its views are followed from then on.
 */
export function PublishDialog({ runId, name, onClose }: { runId: string; name: string; onClose: () => void }) {
  const router = useRouter();
  const [list, setList] = useState<OwnChannel[] | null>(null);
  const [channelId, setChannelId] = useState('');
  const [url, setUrl] = useState('');
  const [views, setViews] = useState('');
  const [likes, setLikes] = useState('');
  const [comments, setComments] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let alive = true;
    void fetch('/api/channels?kind=own', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : { channels: [] }))
      .then((j) => {
        if (!alive) return;
        const cs: OwnChannel[] = j.channels ?? [];
        setList(cs);
        setChannelId(cs[0]?.id ?? '');
      })
      .catch(() => alive && setList([]));
    return () => {
      alive = false;
    };
  }, []);

  // The link's platform picks the channel when there is one on it.
  function onUrl(v: string) {
    setUrl(v);
    const p = videoIdFromUrl(v)?.platform;
    const match = p && list?.find((c) => c.platform === p);
    if (match && list?.find((c) => c.id === channelId)?.platform !== p) setChannelId(match.id);
  }

  async function save() {
    setBusy(true);
    const { ok, j } = await send(`/api/channels/${channelId}/videos`, 'POST', {
      url,
      runId,
      views: numOrNull(views),
      likes: numOrNull(likes),
      comments: numOrNull(comments),
    });
    setBusy(false);
    if (!ok) return toast.error(String(j.error ?? 'Could not save.'));
    const typed = [views, likes, comments].some((x) => String(x ?? '').trim() !== '');
    toast(
      j.readError
        ? typed
          ? 'Marked as published with the numbers you typed: the site could not be read automatically.'
          : 'Marked as published. Its numbers could not be read; type them in on the channel page.'
        : 'Marked as published. Its views are followed from now on.',
      {
      tone: j.readError ? 'info' : 'success',
      action: { label: 'Open channel', onClick: () => router.push(`/channels/${channelId}`) },
      },
    );
    onClose();
  }

  return (
    <Modal
      open
      onClose={onClose}
      title="Mark as published"
      description={`Where "${name}" went out: the channel and the post's link.`}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" disabled={busy || !channelId || !url.trim()} onClick={() => void save()}>
            {busy ? 'Reading the post…' : 'Mark as published'}
          </Button>
        </>
      }
    >
      {list === null ? (
        <p className="flex items-center gap-2 text-secondary text-ink-3">
          <Spinner size={14} /> Loading your channels…
        </p>
      ) : list.length === 0 ? (
        <p className="text-secondary text-ink-3">
          No channels of yours yet.{' '}
          <Link href="/channels" className="text-accent hover:underline">
            Add your channel on Channels
          </Link>{' '}
          first, then come back.
        </p>
      ) : (
        <div className="space-y-4">
          <Field label="Post link">
            <Input data-autofocus value={url} onChange={(e) => onUrl(e.target.value)} placeholder="https://www.tiktok.com/@brand/video/…" />
          </Field>
          <Field label="Channel">
            <Select value={channelId} onChange={(e) => setChannelId(e.target.value)}>
              {list.map((c) => (
                <option key={c.id} value={c.id}>
                  {PLATFORM_LABEL[c.platform]} · {c.name || c.handle}
                </option>
              ))}
            </Select>
          </Field>
          <div className="grid grid-cols-3 gap-3">
            <Field label="Views">
              <Input inputMode="numeric" value={views} onChange={(e) => setViews(e.target.value)} placeholder="auto" />
            </Field>
            <Field label="Likes">
              <Input inputMode="numeric" value={likes} onChange={(e) => setLikes(e.target.value)} placeholder="auto" />
            </Field>
            <Field label="Comments">
              <Input inputMode="numeric" value={comments} onChange={(e) => setComments(e.target.value)} placeholder="auto" />
            </Field>
          </div>
          <p className="text-caption text-ink-3">The numbers are read from the post when the site allows it; type them only when it does not (Instagram, Facebook).</p>
        </div>
      )}
    </Modal>
  );
}
