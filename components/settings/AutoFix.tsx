'use client';

import { useEffect, useState } from 'react';
import { Button, Card, CardHeader, Field, Input, Notice, Switch, toast } from '@/components/ui';
import { ModelPicker, offeredModel, useModelOptions, type ModelOption } from '@/components/ModelPicker';

interface Settings {
  standard: boolean;
  enabled: boolean;
  frames: boolean;
  clips: boolean;
  rounds: boolean;
  maxTries: number;
  sameFault: number;
  refusals: number;
  repeatStop: number;
  secondLook: boolean;
  budget: number;
  flowCredits: number;
  speedMin: number;
  speedMax: number;
  motion: boolean;
  motionMin: number;
  motionMax: number;
  skipStillReference: boolean;
  motionPlan: boolean;
  stillShots: boolean;
  autopilot: boolean;
  strict: boolean;
  freeFixes: boolean;
  warp: boolean;
  holdDisputed: boolean;
  fallbackVideo: string;
  fallbackOnFault: boolean;
  bestTake: boolean;
  agentReview: boolean;
  agentGens: number;
  agentFrameReview: boolean;
  agentFrameGens: number;
}

type NumKey = 'agentFrameGens' | 'agentGens' | 'maxTries' | 'sameFault' | 'repeatStop' | 'refusals' | 'budget' | 'flowCredits' | 'speedMin' | 'speedMax' | 'motionMin' | 'motionMax';

const NUMBERS: { key: NumKey; label: string; hint: string; motion?: boolean }[] = [
  { key: 'maxTries', label: 'Tries per frame or clip', hint: 'The first generation included. After this the shot stops and you are told.' },
  { key: 'sameFault', label: 'Same fault before changing approach', hint: 'Then: the QC’s rewritten prompt, no end frame, a new start frame — not the same take again.' },
  { key: 'repeatStop', label: 'Stop when the same problem shows', hint: 'On this many takes of a shot (the first included) — garbled lettering, a spin, hands, too still: the shot keeps its best take instead of trying again. 0 = off.' },
  { key: 'refusals', label: 'Refusals before changing approach', hint: 'Flow “prominent people” and other refusals.' },
  { key: 'agentFrameGens', label: 'QC agent redraws per frame', hint: 'What the QC agent may spend on the frames of one shot in its frame review, before the clips are made. 0 = earlier versions only.' },
  { key: 'agentGens', label: 'QC agent generations per shot', hint: 'What the QC agent may spend on one shot in its review, besides putting back earlier takes. 0 = earlier takes only.' },
  { key: 'budget', label: 'Auto-fix budget per video (credits)', hint: 'What the fixes of one video may cost in all. 0 = no limit.' },
  { key: 'flowCredits', label: 'Flow credits per run', hint: 'Google Flow plan credits the auto-fix and the QC agent may use on one video — Flow counts as free in the budget above. 0 = no limit.' },
  { key: 'speedMin', label: 'Slowest speed for a person', hint: '1 = real time. Product shots may be squeezed.' },
  { key: 'speedMax', label: 'Fastest speed for a person', hint: 'A clip at 1.9× between clips at 1.0× reads as fast-forward.' },
  { key: 'motionMin', label: 'Least motion', hint: 'Our clip moves less than this × the reference: too still (red). 0.6 caught the “lệch so với video gốc” shots.', motion: true },
  { key: 'motionMax', label: 'Most motion', hint: 'Moves more than this × the reference: too much or too jerky (red).', motion: true },
];

/**
 * The fallback's choices: "never switch" first, then the video models a new video
 * can pick (the environment's default left out: it is the run's own model). A
 * value saved by hand that is not in the list stays shown as it is.
 */
function fallbackOptions(video: ModelOption[], current: string): ModelOption[] {
  const none: ModelOption = { id: '', label: 'None — never switch', detail: 'A refused or wrong shot keeps trying with the run’s own model.', source: 'default', available: true };
  // The Standard's choice (lib/settings/autoFix.ts autoFallback): another family than each run's own model.
  const auto: ModelOption = { id: 'auto', label: 'Automatic — from the run’s model', detail: 'Veo runs → Omni 1.2 Flash; Omni and any other model → Veo 3.1 - Lite.', source: 'default', available: true };
  const list = video.filter((m) => m.id !== 'default');
  const known = !current || current === 'auto' || list.some((m) => m.id === current && offeredModel(m));
  const own: ModelOption[] = known ? [] : [{ id: current, label: current, detail: 'Saved earlier by name.', source: 'default', available: true }];
  return [auto, none, ...own, ...list];
}

/**
 * Settings › QC & auto-fix (lib/settings/autoFix.ts, lib/queue/autoFix.ts):
 * the worker regenerates what QC marks red until it passes, within limits.
 */
export function AutoFixSection() {
  const [s, setS] = useState<Settings | null>(null);
  const [form, setForm] = useState<Record<NumKey, string> | null>(null);
  const [busy, setBusy] = useState(false);
  const [standard, setStandard] = useState<Partial<Settings>>({});
  const [mainVideo, setMainVideo] = useState<string | null>(null);
  const models = useModelOptions();

  const load = (next: Settings, d?: { standard?: Partial<Settings>; mainVideo?: string }) => {
    if (d?.standard) setStandard(d.standard);
    if (d?.mainVideo !== undefined) setMainVideo(d.mainVideo);
    setS(next);
    setForm(Object.fromEntries(NUMBERS.map((n) => [n.key, String(next[n.key])])) as Record<NumKey, string>);
  };

  useEffect(() => {
    fetch('/api/settings/auto-fix')
      .then((r) => r.json())
      .then((d) => d.settings && load(d.settings, d))
      .catch(() => toast('Could not read the settings.', { tone: 'error' }));
  }, []);

  async function save(patch: Partial<Record<keyof Settings, unknown>>) {
    setBusy(true);
    try {
      const r = await fetch('/api/settings/auto-fix', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(patch) });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error ?? 'Could not save.');
      load(d.settings, d);
      toast('Saved.');
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err), { tone: 'error' });
    } finally {
      setBusy(false);
    }
  }

  if (!s || !form) {
    return (
      <Card>
        <CardHeader title="QC & auto-fix" description="Reading…" />
      </Card>
    );
  }

  const dirty = NUMBERS.some((n) => form[n.key] !== String(s[n.key]));
  /** Set by the Standard while it is on: shown, not changed. */
  const locked = (k: keyof Settings) => s.standard && k in standard;
  const saveNumbers = () => void save(Object.fromEntries(NUMBERS.filter((n) => !locked(n.key)).map((n) => [n.key, Number(form[n.key])])));
  const sameAsMain = Boolean(s.fallbackVideo && s.fallbackVideo !== 'auto' && mainVideo && s.fallbackVideo === mainVideo);

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader
          title="Standard"
          description="How the QC judges and fixes — the same in every install of the app. While it is on, the rules below are set by the app and shown locked; what costs you money or depends on your accounts (auto-fix on or off, the autopilot, the budget, Flow credits, the fallback model) stays yours."
        />
        <div className="space-y-3">
          <Switch checked={s.standard} disabled={busy} onChange={(on) => void save({ standard: on })} label="Follow the Standard (recommended)" />
          {s.standard ? (
            <Notice tone="info">The locked settings below follow the Standard. A new version of the app may tune them.</Notice>
          ) : (
            <Notice
              tone="warn"
              action={
                <Button size="sm" variant="secondary" disabled={busy} onClick={() => void save({ standard: true })}>
                  Reset to Standard
                </Button>
              }
            >
              Advanced: you set the rules yourself, starting from the Standard. The QC may fix less, or spend more, than the Standard does.
            </Notice>
          )}
        </div>
      </Card>

      <Card>
        <CardHeader
          title="QC & auto-fix"
          description="Every frame and clip is checked as it is made. With auto-fix on, the worker also checks all frames together, all clips together and the speed of every shot, and makes anything red again — not trimmed — until it passes."
        />
        <div className="space-y-3">
          <Switch checked={s.enabled} disabled={busy} onChange={(on) => void save({ enabled: on })} label="Auto-fix red frames and clips" />
          {s.enabled ? (
            <Notice tone="warn">
              On: each fix is a paid regeneration, charged like one you start yourself. It stays within the limits below and tells you
              (Settings › Notifications, “auto-fix stopped”) when a shot hits one.
            </Notice>
          ) : (
            <Notice tone="info">Off: the QC only reports. Nothing is made again unless you press Redraw or Regenerate.</Notice>
          )}
          <div className="grid gap-2 sm:grid-cols-3">
            <Switch checked={s.frames} disabled={busy || locked('frames')} onChange={(on) => void save({ frames: on })} label="Fix frames at the review" />
            <Switch checked={s.clips} disabled={busy || locked('clips')} onChange={(on) => void save({ clips: on })} label="Fix clips" />
            <Switch checked={s.rounds} disabled={busy || locked('rounds')} onChange={(on) => void save({ rounds: on })} label="Whole-video rounds + speed" />
          </div>
        </div>
      </Card>

      <Card>
        <CardHeader
          title="Autopilot"
          description="Carry a video to the finished export with nobody watching: frames are approved once they all pass, clips are exported once they all pass, the export is checked, and the notice says it was delivered and what is still off."
        />
        <div className="space-y-3">
          <Switch
            checked={s.autopilot}
            disabled={busy || !s.enabled}
            onChange={(on) => void save({ autopilot: on })}
            label={s.enabled ? 'Autopilot: approve, export and check by itself' : 'Autopilot (turn auto-fix on first)'}
          />
          <Switch
            checked={s.strict}
            disabled={busy || locked('strict')}
            onChange={(on) => void save({ strict: on })}
            label="Strict: minor findings on motion, timing, camera, ending, hands and the person count as red"
          />
          <Switch
            checked={s.freeFixes}
            disabled={busy || locked('freeFixes')}
            onChange={(on) => void save({ freeFixes: on })}
            label="Free fix first (trims the clip — off by default): try the stretches of the vendor’s clip that follow the reference best, checked like a new clip"
          />
          <Switch
            checked={s.warp}
            disabled={busy || !s.freeFixes || locked('warp')}
            onChange={(on) => void save({ warp: on })}
            label="Free fix: also re-time a stretch — faster where the clip dawdles, slower where it rushes — so its moves land where the reference’s do"
          />
          <Switch
            checked={s.holdDisputed}
            disabled={busy || locked('holdDisputed')}
            onChange={(on) => void save({ holdDisputed: on })}
            label="Disputed findings wait: a motion or camera finding the measured motion contradicts is not remade by itself — the QC agent or you look first"
          />
          <Switch
            checked={s.secondLook}
            disabled={busy || locked('secondLook')}
            onChange={(on) => void save({ secondLook: on })}
            label="Second look: a take red only for findings the check often gets wrong (set, framing, camera, motion, ending) is checked once more before it is fixed — product and lettering faults are fixed at once"
          />
          <Switch
            checked={s.bestTake}
            disabled={busy || locked('bestTake')}
            onChange={(on) => void save({ bestTake: on })}
            label="Autopilot: a shot out of tries keeps its best take and the video goes on"
          />
          <Switch
            checked={s.agentFrameReview}
            disabled={busy || !s.autopilot || locked('agentFrameReview')}
            onChange={(on) => void save({ agentFrameReview: on })}
            label="Autopilot: before the clips are made, the QC agent reviews every frame against the reference and the photos and redraws what is wrong (uses the Claude plan)"
          />
          <Switch
            checked={s.agentReview}
            disabled={busy || !s.autopilot || locked('agentReview')}
            onChange={(on) => void save({ agentReview: on })}
            label="Autopilot: before export, the QC agent reviews every clip against the reference and fixes what a viewer would see (uses the Claude plan)"
          />
          <Switch
            checked={s.fallbackOnFault}
            disabled={busy || !s.fallbackVideo || locked('fallbackOnFault')}
            onChange={(on) => void save({ fallbackOnFault: on })}
            label="A clip the QC finds wrong is remade with the video model below at once, not only after refusals"
          />
          <div>
            {locked('fallbackVideo') ? (
              <div className="rounded-xl border border-black/[0.08] px-4 py-3">
                <p className="text-[12.5px] font-medium text-ink-2">Video model after refusals</p>
                <p className="mt-1 text-[13.5px]">Automatic — from the run’s model (the Standard)</p>
                <p className="mt-0.5 text-caption text-ink-3">Veo runs → Omni 1.2 Flash; Omni and any other model → Veo 3.1 - Lite.</p>
              </div>
            ) : (
              <ModelPicker
                variant="dropdown"
                title="Video model after refusals"
                name="fallback-video"
                options={fallbackOptions(models.video, s.fallbackVideo)}
                value={s.fallbackVideo}
                onChange={(id) => !busy && id !== s.fallbackVideo && void save({ fallbackVideo: id })}
              />
            )}
            {sameAsMain && (
              <Notice tone="warn" className="mt-2">
                This is the main video model (Settings › General), so nothing switches: a refused or wrong shot is made again with the same model. Pick another one.
              </Notice>
            )}
            <p className="mt-1 text-caption text-ink-3">
              A shot refused this many times (Refusals, below) is made with this model instead. Pick another family than the run’s own (Grok API runs → Veo), or the
              same mistakes come back.
            </p>
          </div>
        </div>
      </Card>

      <Card>
        <CardHeader
          title="Limits"
          description="What keeps the loop from spending without end."
          actions={
            <Button
              size="sm"
              variant="primary"
              disabled={busy || !dirty}
              onClick={saveNumbers}
            >
              Save limits
            </Button>
          }
        />
        <div className="grid gap-4 sm:grid-cols-2">
          {NUMBERS.filter((n) => !n.motion).map((n) => (
            <Field key={n.key} label={n.label} hint={n.hint}>
              <Input inputMode="decimal" disabled={locked(n.key)} value={form[n.key]} onChange={(e) => setForm({ ...form, [n.key]: e.target.value })} />
            </Field>
          ))}
        </div>
      </Card>

      <Card>
        <CardHeader
          title="Motion vs reference"
          description="Part of the speed round: how much each clip moves (the difference from frame to frame) against the same stretch of the reference video. A clip can play at 1.0× and still stand nearly still where the reference moves."
          actions={<Button
              size="sm"
              variant="primary"
              disabled={busy || !dirty}
              onClick={saveNumbers}
            >
              Save
            </Button>}
        />
        <div className="space-y-3">
          <Switch
            checked={s.motionPlan}
            disabled={busy || locked('motionPlan')}
            onChange={(on) => void save({ motionPlan: on })}
            label="Before the clips: rate each shot’s risk of coming out still, and rewrite the motion of shots the reference moves by its product (free)"
          />
          <Switch
            checked={s.stillShots}
            disabled={busy || locked('stillShots')}
            onChange={(on) => void save({ stillShots: on })}
            label="Still shots without a video model (off by default): a shot that is a still picture in the reference — frozen, or one picture zoomed and panned evenly — is made from our frame with the same measured move. Never used for shots the reference filmed. New clones only; Regenerate in the editor makes a real clip."
          />
          <Switch checked={s.motion} disabled={busy || locked('motion')} onChange={(on) => void save({ motion: on })} label="Check motion vs reference" />
          <Switch
            checked={s.skipStillReference}
            disabled={busy || !s.motion || locked('skipStillReference')}
            onChange={(on) => void save({ skipStillReference: on })}
            label="Ignore shots where the reference is nearly still (the ratio means nothing there)"
          />
          <div className="grid gap-4 sm:grid-cols-2">
            {NUMBERS.filter((n) => n.motion).map((n) => (
              <Field key={n.key} label={n.label} hint={n.hint}>
                <Input inputMode="decimal" disabled={!s.motion || locked(n.key)} value={form[n.key]} onChange={(e) => setForm({ ...form, [n.key]: e.target.value })} />
              </Field>
            ))}
          </div>
        </div>
      </Card>

      <Card>
        <CardHeader title="How a video is checked" />
        <ol className="list-decimal space-y-1 pl-5 text-secondary text-ink-2">
          <li>Each start/end frame and each clip, as soon as it is made (against the reference and the product photos).</li>
          <li>All start frames together: the same product, outfit, props and person in every shot.</li>
          <li>All clips together: continuity across the cuts, no shot far off the reference.</li>
          <li>Speed and motion: a person plays at about real time in every shot, and moves about as much as the reference does there.</li>
        </ol>
        <p className="mt-2 text-secondary text-ink-3">
          Each shot’s fixes are listed on the video’s page and in the API (GET /api/runs/&#123;id&#125; → costs[shot].autoFix; GET /api/runs/&#123;id&#125;/auto-fix for the rounds).
        </p>
      </Card>
    </div>
  );
}
