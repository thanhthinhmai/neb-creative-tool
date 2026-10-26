'use client';

import { useRef, useState } from 'react';
import { VoiceSelect } from './voice/VoiceSelect';
import { VoiceLinesEditor } from './voice/VoiceLinesEditor';
import { Badge, Button, Menu, Notice, Segmented } from '@/components/ui';

type Timed = { word: string; start: number; end: number };

/**
 * The words of the ad, to check before (and after) the clips are made: the
 * sound to listen to, the whole script to copy, and each shot's line with its
 * time — clicking a line plays the sound from there.
 *
 * A script ad's words are its voiceover script. A Social clone keeps the
 * reference's own sound, so what it says is written down from the sound
 * (speech-to-text) and shown beside each shot's on-screen text: a copied voice
 * still naming the reference's product is easy to hear past and easy to read.
 */
export function ScriptVoicePanel(props: {
  runId: string;
  social?: boolean;
  script: string;
  audioUrl: string | null;
  voiceId: string;
  speed: number;
  audioSeconds: number | null;
  transcript?: { text: string; words: Timed[]; at: string } | null;
  /** A voiced clone's lines (lib/voice/speak.ts): editable, re-read line by line. */
  voiceLines?: { start: number; end: number; ref: string; text: string }[] | null;
  voiceLinesVoiceId?: string | null;
  shots: { id: string; index: number; startS: number; endS: number; text: string }[];
  onChanged?: () => void;
}) {
  const audio = useRef<HTMLAudioElement>(null);
  const [view, setView] = useState<'shots' | 'script'>('shots');
  const [copied, setCopied] = useState(false);
  const [playing, setPlaying] = useState<{ start: number; end: number } | null>(null);
  const [now, setNow] = useState(0);
  // Whether the sound is playing, kept as state (a ref read during render goes stale).
  const [isPlaying, setIsPlaying] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [edits, setEdits] = useState<Record<number, string>>({});
  const [voiceId, setVoiceId] = useState<string | null>(props.voiceLinesVoiceId ?? null);
  const [editing, setEditing] = useState(false);
  const changed = Object.keys(edits).length > 0 || (voiceId != null && voiceId !== props.voiceLinesVoiceId);

  /** Read the changed lines again (and/or with another voice); the run's sound is replaced. */
  async function reread() {
    setBusy(true);
    setError(null);
    const res = await fetch(`/api/runs/${props.runId}/voice`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ voiceId, lines: Object.entries(edits).map(([index, text]) => ({ index: Number(index), text })) }),
    }).catch(() => null);
    const j = res ? await res.json().catch(() => ({})) : {};
    setBusy(false);
    if (!res?.ok) {
      setError(j.error ?? 'Could not read the lines again.');
      return;
    }
    setEdits({});
    setEditing(false);
    if (audio.current) audio.current.load();
    props.onChanged?.();
  }

  const social = Boolean(props.social);
  const heard = props.transcript ?? null;
  // What is said: the voiceover script, or for a clone what its sound says.
  const spoken = social ? (heard?.text ?? '') : props.script;
  // A Social shot without on-screen text carries its placeholder name ("Shot 2").
  const onScreen = (t: string) => (social && !/^Shot \d+$/.test(t.trim()) ? t.trim() : '');
  const words = spoken.trim().split(/\s+/).filter(Boolean).length;

  // A word belongs to the shot its middle falls in.
  const saidIn = (start: number, end: number) =>
    (heard?.words ?? [])
      .filter((w) => (w.start + w.end) / 2 >= start && (w.start + w.end) / 2 < end)
      .map((w) => w.word)
      .join(' ');

  const rows = props.shots
    .map((s) => ({ ...s, said: social ? saidIn(s.startS, s.endS) : s.text.trim(), shown: onScreen(s.text) }))
    .filter((s) => s.said || s.shown);

  function playFrom(start: number, end: number) {
    const a = audio.current;
    if (!a) return;
    a.currentTime = start;
    setPlaying({ start, end });
    void a.play();
  }

  function onTime() {
    const a = audio.current;
    if (!a) return;
    setNow(a.currentTime);
    // A shot's line plays alone: stop at its end.
    if (playing && a.currentTime >= playing.end) {
      a.pause();
      setPlaying(null);
    }
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(spoken || props.script);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // clipboard blocked — the text is on the page to select by hand
    }
  }

  async function transcribe() {
    setBusy(true);
    setError(null);
    const res = await fetch(`/api/runs/${props.runId}/transcript`, { method: 'POST' });
    if (!res.ok) setError((await res.json().catch(() => ({}))).error ?? 'Could not write down the sound.');
    setBusy(false);
    props.onChanged?.();
  }

  const meta = social
    ? heard
      ? `${words} words heard in ${props.voiceLines?.length ? 'our voiceover' : "the reference's sound"} · written down ${new Date(heard.at).toLocaleString()}`
      : props.voiceLines?.length
        ? 'Our voiceover — not written down yet'
        : "The reference's own sound — not written down yet"
    : `${words} words · voice ${props.voiceId} · ${props.speed}×`;

  return (
    <section className="mt-6 overflow-hidden rounded-card border border-line bg-surface">
      <div className="flex flex-wrap items-start justify-between gap-3 px-5 py-4">
        <div className="min-w-0">
          <h2 className="text-subsection text-ink">Script Voice</h2>
          <p className="break-words text-secondary text-ink-3">
            {meta}
            {props.audioSeconds ? <span className="tabular-nums"> · {props.audioSeconds.toFixed(1)}s</span> : ''}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Segmented
            size="sm"
            value={view}
            onChange={setView}
            options={[
              { id: 'shots', label: 'By shot' },
              { id: 'script', label: 'Full script' },
            ]}
          />
          <Button size="sm" variant="ghost" onClick={() => void copy()}>
            {copied ? 'Copied' : 'Copy'}
          </Button>
          {social && props.audioUrl && (
            <Menu
              label="More"
              items={[
                {
                  label: busy ? 'Listening…' : heard ? 'Write down the sound again' : 'Write down the sound',
                  disabled: busy,
                  onSelect: () => void transcribe(),
                },
              ]}
            />
          )}
        </div>
      </div>

      {error && (
        <div className="px-5 pb-3">
          <Notice tone="danger">{error}</Notice>
        </div>
      )}

      {props.voiceLines?.length ? (
        <div className="border-t border-line px-5 py-3">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-secondary text-ink-2">Voiceover</span>
            <VoiceSelect value={voiceId} disabled={busy} onChange={setVoiceId} />
            <Button size="sm" variant="secondary" onClick={() => setEditing((e) => !e)}>
              {editing ? 'Close the lines' : 'Edit the lines'}
            </Button>
            {changed && (
              <Button
                size="sm"
                variant="primary"
                disabled={busy}
                onClick={() => void reread()}
                title="Only the changed lines are read again (ElevenLabs, cents). Export the video again afterwards."
              >
                {busy ? 'Reading…' : 'Read again and replace the sound'}
              </Button>
            )}
          </div>
          {editing && (
            <div className="mt-3">
              <VoiceLinesEditor lines={props.voiceLines} disabled={busy} onSave={(i, text) => setEdits((e) => ({ ...e, [i]: text }))} />
              <p className="mt-1.5 text-caption text-ink-3">After reading again, export the video again in the Editor to carry the new sound.</p>
            </div>
          )}
        </div>
      ) : null}

      <div className="border-t border-line px-5 py-3">
        {props.audioUrl ? (
          <audio
            ref={audio}
            src={props.audioUrl}
            controls
            preload="metadata"
            onTimeUpdate={onTime}
            onPlay={() => setIsPlaying(true)}
            onPause={() => {
              setIsPlaying(false);
              setPlaying(null);
            }}
            className="h-10 w-full"
          />
        ) : (
          <p className="text-secondary text-ink-3">
            {social ? 'This clone has no sound yet.' : 'The voiceover is not recorded yet — it is made in the first stage.'}
          </p>
        )}
      </div>

      {view === 'script' || !rows.length ? (
        <div className="space-y-4 border-t border-line px-5 py-4">
          {spoken && <p className="whitespace-pre-wrap break-words text-body leading-relaxed text-ink">{spoken}</p>}
          {social && (
            <div>
              <p className="mb-1 text-caption font-medium text-ink-3">On-screen text</p>
              <p className="whitespace-pre-wrap break-words text-body leading-relaxed text-ink-2">{props.script.split(' · ').join('\n')}</p>
            </div>
          )}
        </div>
      ) : (
        <ol className="divide-y divide-line border-t border-line">
          {rows.map((s) => {
            const live = now >= s.startS && now < s.endS && isPlaying;
            return (
              <li key={s.id}>
                <button
                  onClick={() => playFrom(s.startS, s.endS)}
                  disabled={!props.audioUrl}
                  title={props.audioUrl ? 'Play this line' : undefined}
                  className={`flex w-full flex-wrap items-baseline gap-x-3 gap-y-0.5 px-5 py-2.5 text-left sm:flex-nowrap ${live ? 'bg-accent-soft' : 'hover:bg-subtle'}`}
                >
                  <span className="w-14 shrink-0 text-caption font-medium text-ink-3">Shot {s.index + 1}</span>
                  <span className="w-[88px] shrink-0 text-caption tabular-nums text-ink-3">
                    {s.startS.toFixed(1)}–{s.endS.toFixed(1)}s
                  </span>
                  <span className="min-w-0 basis-full sm:basis-auto sm:flex-1">
                    {s.said && <span className="block break-words text-body leading-snug text-ink">{s.said}</span>}
                    {s.shown && (
                      <span className="mt-1 flex items-baseline gap-1.5 break-words text-secondary leading-snug text-ink-3">
                        <Badge className="h-5 shrink-0 px-1.5">Text</Badge>
                        <span className="min-w-0">{s.shown}</span>
                      </span>
                    )}
                  </span>
                  {props.audioUrl && (
                    <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor" aria-hidden className="hidden shrink-0 text-ink-4 sm:block">
                      <path d="M7 4.5v15a1 1 0 0 0 1.5.86l12.5-7.5a1 1 0 0 0 0-1.72L8.5 3.64A1 1 0 0 0 7 4.5z" />
                    </svg>
                  )}
                </button>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}
