'use client';

import { useMemo, useState } from 'react';
import { ALL_STYLES } from '@/lib/domain/styles';
import { usableGenLengths, type GenLength } from '@/lib/domain/types';
import {
  REGEN_MODES,
  estimateRegen,
  estimateNewClip,
  costLabel,
  type RegenMode,
  type PriceSheet,
} from '@/lib/domain/pricing';
import { ClipThumb, type ClipAsset, type EditorSegment } from './shared';
import { Button, CONTROL, Modal, Notice, Segmented, Select as UiSelect } from '@/components/ui';

const AREA = `${CONTROL} w-full resize-y py-2 leading-relaxed`;

type Tab = 'regenerate' | 'replace' | 'new';

/**
 * The three ways to change what is on screen, and the reason the whole product
 * is usable at a ~1-in-10 failure rate.
 *
 * The Regenerate ladder is ordered cheapest-first on purpose: most bad clips
 * are bad ANIMATION over a perfectly good frame, so re-rolling only the video
 * is both cheaper and likelier to work than starting the shot over.
 */
export function GenerateModal(props: {
  runId: string;
  initialTab?: Tab;
  /** Pre-picked on the Replace tab — set when opened from a spare clip's card. */
  initialAssetId?: string | null;
  segment: EditorSegment | null;
  segments: EditorSegment[];
  assets: ClipAsset[];
  prices: PriceSheet;
  onClose: () => void;
  onDone: () => void;
}) {
  const [tab, setTab] = useState<Tab>(props.initialTab ?? 'regenerate');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function send(url: string, body: unknown) {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error ?? `Request failed (${res.status})`);
      props.onDone();
      props.onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal open onClose={props.onClose} title="Generate" width={680}>
        <Segmented
          size="sm"
          className="mb-4"
          value={tab}
          onChange={setTab}
          options={[
            { id: 'regenerate', label: 'Regenerate' },
            { id: 'replace', label: 'Replace' },
            { id: 'new', label: 'New clip' },
          ]}
        />

        {tab === 'regenerate' && (
          <RegenerateTab segment={props.segment} prices={props.prices} busy={busy} onSubmit={(b) => send(`/api/segments/${props.segment!.id}/generate`, b)} />
        )}
        {tab === 'replace' && (
          <ReplaceTab
            segment={props.segment}
            assets={props.assets}
            initialAssetId={props.initialAssetId ?? null}
            busy={busy}
            onSubmit={(assetId) =>
              send(`/api/segments/${props.segment!.id}/generate`, { action: 'replace', assetId })
            }
          />
        )}
        {tab === 'new' && (
          <NewClipTab
            segments={props.segments}
            prices={props.prices}
            busy={busy}
            onSubmit={(b) => send(`/api/editor/${props.runId}/clips`, b)}
          />
        )}

        {error && (
          <Notice tone="danger" className="mt-3">
            {error}
          </Notice>
        )}
    </Modal>
  );
}

// ── Regenerate ───────────────────────────────────────────────────────────────

function RegenerateTab(props: {
  segment: EditorSegment | null;
  prices: PriceSheet;
  busy: boolean;
  onSubmit: (body: Record<string, unknown>) => void;
}) {
  const [mode, setMode] = useState<RegenMode>('video_only');
  const [note, setNote] = useState('');
  const [framePrompt, setFramePrompt] = useState('');
  const [animationPrompt, setAnimationPrompt] = useState('');
  const seg = props.segment;

  if (!seg) return <Empty>Select a clip on the timeline first.</Empty>;

  // A clip whose frame failed has no frame to keep, so "video only" is not an
  // option: the server upgrades it to frame + video and charges for that. The
  // picker shows the same thing, so the price on the button is the price paid.
  const noFrame = !seg.frameUrl;
  const effectiveMode: RegenMode = noFrame && mode === 'video_only' ? 'frame_and_video' : mode;
  const cost = estimateRegen(effectiveMode, seg.genLength as GenLength, props.prices, { copied: Boolean(seg.sceneUrl), needsEndFrame: seg.needsEndFrame });
  const blocked = effectiveMode === 'fix_with_ai' && !note.trim();

  return (
    <div>
      <p className="mb-3 text-secondary text-ink-3">
        Regenerating: <span className="font-medium text-ink">Segment {seg.index + 1}</span> ·{' '}
        {(seg.endS - seg.startS).toFixed(2)}s
      </p>
      {noFrame && (
        <Notice tone="warn" className="mb-3">
          This clip has no starter frame — it failed to generate. Any fix makes a new frame first.
        </Notice>
      )}

      <div className="space-y-2">
        {REGEN_MODES.map((m) => (
          <label
            key={m.mode}
            className={`flex items-start gap-3 rounded-control border px-3.5 py-3 transition-colors ${
              noFrame && m.mode === 'video_only'
                ? 'cursor-not-allowed border-line opacity-45'
                : effectiveMode === m.mode
                  ? 'cursor-pointer border-accent-line bg-accent-soft'
                  : 'cursor-pointer border-line hover:border-line-strong hover:bg-subtle'
            }`}
          >
            <input
              type="radio"
              disabled={noFrame && m.mode === 'video_only'}
              checked={effectiveMode === m.mode}
              onChange={() => setMode(m.mode)}
              className="mt-0.5 size-4 shrink-0 accent-[var(--color-accent)]"
            />
            <span className="min-w-0 flex-1">
              <span className="block text-body font-medium text-ink">{m.label}</span>
              <span className="block text-secondary text-ink-3">{m.detail}</span>
            </span>
            <span className="shrink-0 whitespace-nowrap text-secondary tabular-nums text-ink-2">
              {m.upperBound ? 'up to ' : ''}
              {costLabel(estimateRegen(m.mode, seg.genLength as GenLength, props.prices, { copied: Boolean(seg.sceneUrl), needsEndFrame: seg.needsEndFrame }), props.prices.billing)}
            </span>
          </label>
        ))}
      </div>

      {effectiveMode === 'edit_prompts' && (
        <div className="mt-3 space-y-2">
          <Field label="Frame prompt — subject and composition only">
            <textarea
              rows={3}
              defaultValue={seg.frameSubject || seg.framePrompt}
              onChange={(e) => setFramePrompt(e.target.value)}
              className={AREA}
            />
          </Field>
          <Field label="Animation prompt — one action, one camera move">
            <textarea
              rows={2}
              defaultValue={seg.animationSubject || seg.animationPrompt}
              onChange={(e) => setAnimationPrompt(e.target.value)}
              className={AREA}
            />
          </Field>
          <p className="text-caption text-ink-3">
            The style fragment is re-appended automatically — do not write style words here.
          </p>
        </div>
      )}

      {effectiveMode === 'fix_with_ai' && (
        <div className="mt-3">
          <Field label="What is wrong with this clip?">
            <textarea
              rows={3}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="e.g. her hand is deformed and she moves too much"
              className={AREA}
            />
          </Field>
        </div>
      )}

      {/* Not a rung of the ladder above: nothing is generated. For shots where
          a small product is the point — the video model never sees the product
          photo and redraws it on every frame; the starter frame got it right. */}
      {!noFrame && (
        <div className="mt-3 flex flex-wrap items-center justify-between gap-3 rounded-control border border-line px-4 py-3">
          <span className="min-w-0 flex-1">
            <span className="block text-body text-ink">Still frame — keep this exact picture</span>
            <span className="block text-caption text-ink-3">
              Slow camera push over the starter frame, no AI motion. Best when the product must
              look exactly right (gummies, labels).
            </span>
          </span>
          <Button size="sm" variant="secondary" disabled={props.busy} onClick={() => props.onSubmit({ action: 'still' })}>
            Use still · free
          </Button>
        </div>
      )}

      <div className="mt-4 flex items-center justify-end gap-3">
        <Button
          variant="accent"
          disabled={props.busy || blocked}
          onClick={() =>
            props.onSubmit({ mode: effectiveMode, note, framePrompt, animationPrompt })
          }
        >
          {props.busy ? 'Queueing…' : `✦ Regenerate · ${costLabel(cost, props.prices.billing)}`}
        </Button>
      </div>
    </div>
  );
}

// ── Replace ──────────────────────────────────────────────────────────────────

function ReplaceTab(props: {
  segment: EditorSegment | null;
  assets: ClipAsset[];
  initialAssetId: string | null;
  busy: boolean;
  onSubmit: (assetId: string) => void;
}) {
  const [picked, setPicked] = useState<string | null>(props.initialAssetId);
  if (!props.segment) return <Empty>Select a clip on the timeline first.</Empty>;

  const ready = props.assets.filter((a) => a.videoUrl);
  if (ready.length === 0) {
    return <Empty>No spare clips yet. Make one on the “New clip” tab, then swap it in here.</Empty>;
  }

  return (
    <div>
      <p className="mb-3 text-secondary text-ink-3">
        Swap the pixels in <span className="font-medium text-ink">Segment {props.segment.index + 1}</span>.
        Timing does not change, and nothing is generated — so this is free.
      </p>
      <div className="grid grid-cols-3 gap-2 sm:grid-cols-4">
        {ready.map((a) => (
          <button
            key={a.id}
            onClick={() => setPicked(a.id)}
            className={`min-w-0 overflow-hidden rounded-control border-2 ${
              picked === a.id ? 'border-accent' : 'border-transparent hover:border-line-strong'
            }`}
          >
            <div className="aspect-[9/16]">
              <ClipThumb url={a.videoUrl ?? a.frameUrl} label={a.label} />
            </div>
            <span className="block truncate px-1 py-1 text-caption text-ink-2">{a.label}</span>
          </button>
        ))}
      </div>
      <div className="mt-4 flex justify-end">
        <Button variant="primary" disabled={!picked || props.busy} onClick={() => props.onSubmit(picked!)}>
          {props.busy ? 'Replacing…' : 'Replace · free'}
        </Button>
      </div>
    </div>
  );
}

// ── New clip ─────────────────────────────────────────────────────────────────

function NewClipTab(props: {
  segments: EditorSegment[];
  prices: PriceSheet;
  busy: boolean;
  onSubmit: (body: Record<string, unknown>) => void;
}) {
  const [description, setDescription] = useState('');
  const [writePrompts, setWritePrompts] = useState(true);
  const [source, setSource] = useState<'prompt' | 'timeline'>('prompt');
  const [clipKey, setClipKey] = useState<string | null>(null);
  const [frameIdx, setFrameIdx] = useState(0);
  const [keepCharacters, setKeepCharacters] = useState(false);
  const [styleId, setStyleId] = useState<string>('');
  const [genLength, setGenLength] = useState<GenLength>(5);

  const clip = props.segments.find((s) => s.key === clipKey) ?? null;

  /**
   * Frame filmstrip. Against real providers these are decoded frames; against
   * mocks they are deterministic stand-ins so the flow — pick a clip, pick the
   * frame where the character looks right, reuse it as an identity reference —
   * is still exercisable end to end.
   */
  const frames = useMemo(() => {
    if (!clip) return [];
    const n = 8;
    const dur = clip.endS - clip.startS;
    return Array.from({ length: n }, (_, i) => ({
      t: +(clip.startS + (dur * i) / (n - 1)).toFixed(2),
      url: `${clip.frameUrl ?? clip.videoUrl ?? clip.key}#f${i}`,
    }));
  }, [clip]);

  const identityFrameUrl = keepCharacters && frames[frameIdx] ? frames[frameIdx].url : null;
  const cost = estimateNewClip(genLength, props.prices, { writePrompts });

  return (
    <div>
      <Field label="Describe the clip you want">
        <textarea
          rows={3}
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          placeholder='e.g. "the bottle dropping into a pool of water in slow motion, bubbles everywhere"'
          className={AREA}
        />
      </Field>

      <div className="mb-4 mt-2">
        <Segmented
          size="sm"
          value={writePrompts ? 'help' : 'manual'}
          onChange={(v) => setWritePrompts(v === 'help')}
          options={[
            { id: 'help', label: '✦ Review prompt help' },
            { id: 'manual', label: 'Write prompts manually' },
          ]}
        />
      </div>

      <p className="mb-1.5 text-caption font-medium text-ink-2">Starter frame</p>
      <div className="mb-2 flex flex-wrap gap-1.5">
        <TabBtn active={source === 'prompt'} onClick={() => setSource('prompt')}>
          Generate from prompt
        </TabBtn>
        <TabBtn active={source === 'timeline'} onClick={() => setSource('timeline')}>
          Grab from timeline
        </TabBtn>
      </div>

      {source === 'prompt' ? (
        <p className="mb-4 text-caption text-ink-3">
          A new starter frame is generated from the frame prompt above, then the clip animates out
          of it.
        </p>
      ) : (
        <div className="mb-4">
          <div className="grid max-h-40 grid-cols-2 gap-1.5 overflow-y-auto sm:grid-cols-4">
            {props.segments.map((s) => (
              <button
                key={s.key}
                onClick={() => {
                  setClipKey(s.key);
                  setFrameIdx(0);
                }}
                className={`flex min-w-0 items-center gap-1.5 rounded-control border px-1.5 py-1 text-left ${
                  clipKey === s.key ? 'border-accent bg-accent-soft' : 'border-line hover:border-line-strong'
                }`}
              >
                <span className="h-6 w-6 shrink-0 overflow-hidden rounded-full">
                  <ClipThumb url={s.frameUrl ?? s.videoUrl} label={s.key} />
                </span>
                <span className="truncate text-caption text-ink-2">Segment {s.index + 1}</span>
              </button>
            ))}
          </div>

          {clip && (
            <>
              <div className="mt-2 flex gap-1 overflow-x-auto">
                {frames.map((f, i) => (
                  <button
                    key={i}
                    onClick={() => setFrameIdx(i)}
                    className={`shrink-0 overflow-hidden rounded-md border-2 ${
                      frameIdx === i ? 'border-accent' : 'border-transparent'
                    }`}
                  >
                    <span className="block h-12 w-9">
                      <ClipThumb url={f.url} />
                    </span>
                    <span className="block bg-black/60 text-center text-[11px] tabular-nums text-white">
                      {f.t}s
                    </span>
                  </button>
                ))}
              </div>
              <label className="mt-2 flex items-start gap-2 text-secondary text-ink-2">
                <input
                  type="checkbox"
                  checked={keepCharacters}
                  onChange={(e) => setKeepCharacters(e.target.checked)}
                  className="mt-0.5 size-4 shrink-0 accent-[var(--color-accent)]"
                />
                <span>
                  <span className="block">Keep characters from this clip</span>
                  <span className="block text-caption text-ink-3">
                    Uses the selected frame as an identity reference so the same people appear.
                  </span>
                </span>
              </label>
            </>
          )}
        </div>
      )}

      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Style">
          <UiSelect
            value={styleId}
            onChange={(e) => setStyleId(e.target.value)}
          >
            <option value="">No style</option>
            {ALL_STYLES.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </UiSelect>
        </Field>
        <Field label="Length">
          <div className="flex gap-1.5">
            {usableGenLengths().map((l) => (
              <TabBtn key={l} active={genLength === l} onClick={() => setGenLength(l)}>
                <span className="tabular-nums">{l}s</span>
              </TabBtn>
            ))}
          </div>
        </Field>
      </div>

      <div className="mt-4 flex items-center justify-end gap-3">
        <Button
          variant="accent"
          disabled={props.busy || (writePrompts && !description.trim())}
          onClick={() =>
            props.onSubmit({
              description,
              genLength,
              styleId: styleId || null,
              writePrompts,
              identityFrameUrl,
              framePrompt: writePrompts ? undefined : description,
              animationPrompt: writePrompts ? undefined : description,
            })
          }
        >
          {props.busy ? 'Queueing…' : `✦ Generate clip · ${costLabel(cost, props.prices.billing)}`}
        </Button>
      </div>
    </div>
  );
}

// ── bits ─────────────────────────────────────────────────────────────────────

function Field(props: { label: string; children: React.ReactNode }) {
  return (
    <label className="block min-w-0">
      <span className="mb-1.5 block text-caption font-medium text-ink-2">{props.label}</span>
      {props.children}
    </label>
  );
}

function TabBtn(props: { active: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      onClick={props.onClick}
      type="button"
      aria-pressed={props.active}
      className={`h-8 rounded-control border px-3 text-[13px] transition-colors ${
        props.active ? 'border-accent-line bg-accent-soft font-medium text-accent' : 'border-line-strong bg-surface text-ink-2 hover:bg-subtle'
      }`}
    >
      {props.children}
    </button>
  );
}

function Empty({ children }: { children: React.ReactNode }) {
  return (
    <div className="rounded-control border border-dashed border-line-strong px-4 py-8 text-center text-body text-ink-3">
      {children}
    </div>
  );
}
