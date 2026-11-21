'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { Badge, Button, Card, Notice, PageHeader, Spinner, Textarea, toast } from '@/components/ui';
import { Markdown } from '@/components/flo/Markdown';
import { type Area, ErasePanel } from './ErasePanel';

interface Shot {
  index: number;
  startS: number;
  endS: number;
  frameUrl: string | null;
  overlayText: string | null;
}
interface Message {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  activity: { label: string }[];
}
interface Edit {
  id: string;
  name: string;
  status: 'processing' | 'ready' | 'failed';
  error: string | null;
  conversationId: string | null;
  previewUrl: string | null;
  aspectRatio: string | null;
  durationS: number | null;
  sourceDurationS: number | null;
  hasSpeech: boolean;
  undo: string | null;
  exportUrl: string | null;
  erase: Area[];
  eraseEstimateS: number;
  erasing: { shot: number; shots: number; done: number; total: number } | null;
  previewBuilding: boolean;
  previewError: string | null;
}

const IDEAS = [
  'Watch the video and sum up each shot for me',
  'Hide all the text already in the video',
  'Drop the last shot and cut the video to 15 seconds',
  'Make the table light wood in shot 1',
];

/** One uploaded video: its preview and shots on the left, the chat with the video editor agent on the right. */
export function EditWorkspace({ id }: { id: string }) {
  const [edit, setEdit] = useState<Edit | null>(null);
  const [shots, setShots] = useState<Shot[]>([]);
  const [messages, setMessages] = useState<Message[]>([]);
  const [input, setInput] = useState('');
  const [streaming, setStreaming] = useState(false);
  const [streamText, setStreamText] = useState('');
  const [streamActivity, setStreamActivity] = useState<string[]>([]);
  const [building, setBuilding] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [missing, setMissing] = useState(false);
  const [erasePanel, setErasePanel] = useState(false);
  const player = useRef<HTMLVideoElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  const bottom = useRef<HTMLDivElement>(null);

  const load = useCallback(async () => {
    const res = await fetch(`/api/video-edit/${id}`, { cache: 'no-store' }).catch(() => null);
    if (res?.status === 404) {
      setMissing(true);
      return null;
    }
    const j = res?.ok ? await res.json() : null;
    if (!j) return null;
    setEdit(j.edit);
    setShots(j.shots);
    setMessages(j.messages);
    return j.edit as Edit;
  }, [id]);

  useEffect(() => {
    let alive = true;
    let timer: ReturnType<typeof setTimeout>;
    const tick = async () => {
      const e = await load();
      if (alive && e?.status === 'processing') timer = setTimeout(tick, 3000);
    };
    void tick();
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [load]);

  // While erasing (or a chat turn rebuilds the preview), follow how far it is.
  const following = busy === 'erase' || building || Boolean(edit?.previewBuilding);
  useEffect(() => {
    if (!following) return;
    const t = setInterval(() => void load(), 2500);
    return () => clearInterval(t);
  }, [following, load]);

  useEffect(() => {
    bottom.current?.scrollIntoView({ block: 'end' });
  }, [messages.length, streamText, streamActivity.length, building]);

  async function send(text: string) {
    const message = text.trim();
    if (!message || streaming || !edit) return;
    setInput('');
    setError(null);
    setStreaming(true);
    setStreamText('');
    setStreamActivity([]);
    setMessages((m) => [...m, { id: `local-${Date.now()}`, role: 'user', text: message, activity: [] }]);
    const controller = new AbortController();
    abortRef.current = controller;
    try {
      const res = await fetch(`/api/video-edit/${id}/chat`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ message }),
        signal: controller.signal,
      });
      if (!res.ok || !res.body) throw new Error(((await res.json().catch(() => ({}))) as { error?: string }).error ?? `Request failed (${res.status})`);
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const frames = buffer.split('\n\n');
        buffer = frames.pop() ?? '';
        for (const frame of frames) {
          const line = frame.split('\n').find((l) => l.startsWith('data: '));
          if (!line) continue;
          let event: { type: string; [k: string]: unknown };
          try {
            event = JSON.parse(line.slice(6));
          } catch {
            continue;
          }
          if (event.type === 'text') setStreamText((t) => t + String(event.delta));
          else if (event.type === 'activity') setStreamActivity((a) => [...a, String(event.label)]);
          else if (event.type === 'building') setBuilding(true);
          else if (event.type === 'preview') {
            setBuilding(false);
            setEdit((e) => (e ? { ...e, previewUrl: String(event.url) } : e));
          } else if (event.type === 'error') setError(String(event.message));
        }
      }
    } catch (e) {
      if ((e as Error).name !== 'AbortError') setError(e instanceof Error ? e.message : String(e));
    } finally {
      setStreaming(false);
      setBuilding(false);
      setStreamText('');
      setStreamActivity([]);
      abortRef.current = null;
      if (controller.signal.aborted) await new Promise((r) => setTimeout(r, 1200));
      await load();
    }
  }

  function stop() {
    if (edit?.conversationId)
      void fetch('/api/flo/chat/stop', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ conversationId: edit.conversationId }) }).catch(() => {});
    abortRef.current?.abort();
  }

  async function action(name: 'undo' | 'export' | 'erase', extra: Record<string, unknown> = {}) {
    setBusy(name);
    const res = await fetch(`/api/video-edit/${id}/actions`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: name, ...extra }) }).catch(() => null);
    const j = res ? await res.json().catch(() => ({})) : {};
    if (!res?.ok) {
      setBusy(null);
      toast(j.error ?? 'That did not work.', { tone: 'error' });
      await load();
      return;
    }
    if (name === 'erase') {
      // The server erases in the background (minutes): follow it until the new preview is up.
      const areas = (extra.areas as Area[]).length;
      setErasePanel(false);
      if (areas && j.estimateS > 60) toast(`Erasing started: up to about ${Math.round(j.estimateS / 60)} min. You can leave the page; it keeps going.`, { tone: 'info' });
      let e: Edit | null = null;
      for (let misses = 0; misses < 40; ) {
        await new Promise((r) => setTimeout(r, 2500));
        e = await load();
        if (!e) misses++;
        else if (!e.previewBuilding) break;
      }
      setBusy(null);
      if (e?.previewError) toast(`Erasing failed: ${e.previewError}`, { tone: 'error' });
      else toast(areas ? 'Erased. Play the preview to check it.' : 'Erasing removed.', { tone: 'success' });
      return;
    }
    setBusy(null);
    if (name === 'undo') toast(`Undone: ${j.undone}`, { tone: 'success' });
    if (name === 'export') toast('The final video is rendered.', { tone: 'success' });
    await load();
  }

  if (missing) return <Notice tone="danger">This edit does not exist (or was deleted).</Notice>;
  if (!edit) return <p className="text-body text-ink-3">Reading…</p>;

  const wide = edit.aspectRatio === '16:9';
  // Buttons wait while the preview is rebuilt, also one started before the page was opened.
  const locked = streaming || busy !== null || edit.previewBuilding;
  const fmt = (n: number) => `${n.toFixed(1)}s`;

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Edit video"
        title={edit.name}
        back={{ href: '/edit-video' }}
        description={
          edit.status === 'ready' && edit.durationS != null
            ? `${fmt(edit.durationS)} now · ${shots.length} shots · source ${fmt(edit.sourceDurationS ?? 0)}${edit.hasSpeech ? ' · speech found' : ' · no speech'}`
            : undefined
        }
      />

      {edit.status === 'processing' && (
        <Card>
          <div className="flex items-center gap-3 text-body text-ink-2">
            <Spinner /> Analysing the video: finding the cuts and writing down what is said. About a minute.
          </div>
        </Card>
      )}
      {edit.status === 'failed' && <Notice tone="danger">{edit.error ?? 'The video could not be analysed.'}</Notice>}

      {edit.status === 'ready' && (
        <div className="grid gap-6 lg:grid-cols-[minmax(0,400px)_minmax(0,1fr)]">
          <div className="space-y-4">
            <Card padded={false} className="overflow-hidden">
              <div className={`relative bg-black ${wide ? 'aspect-video' : edit.aspectRatio === '1:1' ? 'aspect-square' : 'aspect-[9/16] max-h-[70vh]'} mx-auto`}>
                {edit.previewUrl && <video ref={player} key={edit.previewUrl} src={edit.previewUrl} controls playsInline className="size-full object-contain" />}
                {(building || busy === 'erase' || edit.previewBuilding) && (
                  <div className="absolute inset-x-0 top-0 flex items-center justify-center gap-2 bg-black/60 py-2 text-caption text-white tabular-nums">
                    <Spinner size={14} />
                    {edit.erasing
                      ? `Erasing shot ${edit.erasing.shot}/${edit.erasing.shots} · frame ${edit.erasing.done}/${edit.erasing.total}`
                      : 'Rendering the new preview…'}
                  </div>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-2 border-t border-line p-3">
                <Button size="sm" variant="ghost" disabled={!edit.undo || locked} title={edit.undo ? `Undo: ${edit.undo}` : 'Nothing to undo'} onClick={() => void action('undo')}>
                  {busy === 'undo' ? 'Undoing…' : 'Undo'}
                </Button>
                <Button size="sm" variant="ghost" disabled={locked} onClick={() => setErasePanel((v) => !v)}>
                  {edit.erase.length ? `Erase (${edit.erase.length})` : 'Erase area'}
                </Button>
                {/* min-w: on a narrow toolbar it wraps to its own line instead of shrinking to a lone letter. */}
                <span className="min-w-32 flex-1 truncate text-caption text-ink-3" title={edit.undo ? `Last: ${edit.undo}` : undefined}>
                  {edit.undo ? `Last: ${edit.undo}` : 'No changes yet'}
                </span>
                <Button size="sm" variant="primary" disabled={locked} onClick={() => void action('export')}>
                  {busy === 'export' ? 'Rendering…' : 'Render final'}
                </Button>
                {edit.exportUrl && (
                  <Button size="sm" href={edit.exportUrl} external>
                    Download
                  </Button>
                )}
              </div>
            </Card>

            {erasePanel && (
              <ErasePanel
                id={id}
                shots={shots.length}
                aspect={edit.aspectRatio}
                current={edit.erase.map(({ x, y, w, h }) => ({ x, y, w, h }))}
                perArea={edit.eraseEstimateS}
                running={busy === 'erase' || edit.previewBuilding}
                onRun={(areas) => void action('erase', { areas })}
                onClose={() => setErasePanel(false)}
              />
            )}

            <div>
              <p className="mb-2 text-caption text-ink-3">Shots (click to jump there)</p>
              <div className="no-scrollbar flex gap-2 overflow-x-auto pb-1">
                {shots.map((s) => (
                  <button
                    key={s.index}
                    type="button"
                    onClick={() => {
                      if (player.current) {
                        player.current.currentTime = s.startS + 0.02;
                        void player.current.play().catch(() => {});
                      }
                    }}
                    className="w-16 shrink-0 text-left"
                  >
                    <div className={`overflow-hidden rounded-control border border-line bg-subtle ${wide ? 'aspect-video' : 'aspect-[9/16]'}`}>
                      {s.frameUrl && <img src={s.frameUrl} alt={`Shot ${s.index + 1}`} className="size-full object-cover" />}
                    </div>
                    <p className="mt-1 text-caption text-ink-2 tabular-nums">
                      #{s.index + 1} · {(s.endS - s.startS).toFixed(1)}s
                    </p>
                  </button>
                ))}
              </div>
            </div>
          </div>

          <Card padded={false} className="flex min-h-[560px] flex-col lg:h-[calc(100vh-180px)]">
            <div className="flex-1 space-y-4 overflow-y-auto p-5">
              {!messages.length && !streaming && (
                <div className="space-y-3">
                  <p className="text-body text-ink-2">Tell the editor what to change — in Vietnamese or English. It can cut, reorder, trim, speed up, hide burned-in text, add text and captions, mute, and change what is in a shot with AI (paid, it asks first).</p>
                  <div className="flex flex-wrap gap-2">
                    {IDEAS.map((idea) => (
                      <button key={idea} type="button" onClick={() => void send(idea)} className="rounded-full border border-line bg-surface px-3 py-1.5 text-secondary text-ink-2 hover:bg-subtle">
                        {idea}
                      </button>
                    ))}
                  </div>
                </div>
              )}
              {messages.map((m) => (
                <Bubble key={m.id} message={m} />
              ))}
              {streaming && (
                <div className="space-y-2">
                  {streamActivity.length > 0 && (
                    <div className="flex flex-wrap gap-1.5">
                      {streamActivity.map((a, i) => (
                        <Badge key={i} tone={i === streamActivity.length - 1 && !streamText ? 'accent' : 'neutral'} pulse={i === streamActivity.length - 1 && !streamText}>
                          {a}
                        </Badge>
                      ))}
                    </div>
                  )}
                  {streamText ? <Markdown text={streamText} className="text-body text-ink-2" /> : !streamActivity.length && <Spinner />}
                </div>
              )}
              {error && <Notice tone="danger">{error}</Notice>}
              <div ref={bottom} />
            </div>
            <div className="border-t border-line p-3">
              <div className="flex items-end gap-2">
                <Textarea
                  rows={2}
                  value={input}
                  onChange={(e) => setInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.shiftKey) {
                      e.preventDefault();
                      void send(input);
                    }
                  }}
                  placeholder="e.g. Drop shot 3, hide the text at the bottom, add “Sale 50%” to the first shot…"
                  className="min-h-[44px] flex-1 resize-none"
                  disabled={streaming}
                />
                {streaming ? (
                  <Button variant="secondary" onClick={stop}>
                    Stop
                  </Button>
                ) : (
                  <Button variant="primary" disabled={!input.trim()} onClick={() => void send(input)}>
                    Send
                  </Button>
                )}
              </div>
            </div>
          </Card>
        </div>
      )}
    </div>
  );
}

function Bubble({ message }: { message: Message }) {
  if (message.role === 'user')
    return (
      <div className="flex justify-end">
        <div className="max-w-[85%] whitespace-pre-wrap rounded-card bg-selected px-4 py-2.5 text-body text-ink">{message.text}</div>
      </div>
    );
  return (
    <div className="space-y-2">
      {message.activity.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {message.activity.map((a, i) => (
            <Badge key={i}>{a.label}</Badge>
          ))}
        </div>
      )}
      <Markdown text={message.text} className="text-body text-ink-2" />
    </div>
  );
}
