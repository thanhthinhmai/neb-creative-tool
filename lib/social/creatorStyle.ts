import { and, eq, inArray } from 'drizzle-orm';
import { db } from '../db';
import { socialProjects, socialTemplates } from '../db/schema';
import type { CaptionLook } from './captionLook';
import type { DetectedShot } from './video';

/**
 * A creator's style, from 3–5 of their videos — no AI: what stays the same in
 * every video (STEADY: the creator's formula, what a clone must keep) and what
 * changes (VARIES: free to follow the reference at hand). Idea from
 * github.com/kelano86/reverse-video's compare.py.
 *
 * Measured from what each video's analysis already holds (shots and their
 * cuts, camera, on-screen text, words said, captions): nothing is re-read.
 * The STEADY lines can be added to a template's notes, which the frame and
 * clip checks read for every clone made from it (qcNotesFor).
 */

export const STYLE_LIMITS = {
  /** Videos compared. */
  min: 3,
  max: 5,
  /** A number is steady when its spread (largest ÷ smallest, or ± for shares) stays within this… */
  ratio: 1.6,
  /** …a share (0–1) within this much of each other… */
  share: 0.25,
  /** …and a category is steady when this share of the videos have the same one. */
  same: 0.8,
} as const;

export interface VideoTraits {
  projectId: string;
  name: string;
  durationS: number;
  shots: number;
  /** Mean shot length, seconds. */
  shotS: number;
  /** The first shot's length: the hook. */
  hookS: number;
  /** Shares of the cuts: flash or whip transitions; punch-ins and jump cuts (same set). Null: not measured (an older analysis). */
  styledCuts: number | null;
  sameSetCuts: number | null;
  /** Share of the shots where the camera moves (measured); null when not measured. */
  moving: number | null;
  /** Share of the shots with words on screen (the analysis). */
  onScreenText: number;
  /** Share of the shots with a person (worn / lifestyle). */
  person: number;
  /** The most common shot kind. */
  mainKind: string;
  /** Words said per second; 0 when nothing is said. */
  wordsPerS: number;
  /** The caption style when captions were read (soft-shadow, box…); null when none. */
  captions: string | null;
}

export interface StyleTrait {
  name: string;
  verdict: 'steady' | 'varies';
  /** Each video's value, in the order given. */
  values: (number | string | null)[];
  /** One line, e.g. "hook 1.1–1.4 s". */
  summary: string;
}

export interface CreatorStyle {
  videos: { projectId: string; name: string }[];
  traits: StyleTrait[];
  /** The steady traits as notes for a template ("STEADY in all 4 videos: …"). */
  notes: string;
}

const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
const r2 = (v: number) => Math.round(v * 100) / 100;

/** A video's traits from its project row. Pure. */
export function traitsOf(p: { id: string; name: string; durationS: number; analysis: Record<string, unknown> | null; referenceTranscript: { words?: { start: number; end: number }[] } | null }): VideoTraits | null {
  const a = (p.analysis ?? {}) as { shots?: { kind?: string; onScreenText?: string }[]; detected?: DetectedShot[]; captionLook?: CaptionLook | null };
  const det = a.detected ?? [];
  const shots = a.shots ?? [];
  if (!det.length) return null;
  const cuts = det.slice(1);
  const kinds = new Map<string, number>();
  for (const s of shots) if (s.kind) kinds.set(s.kind, (kinds.get(s.kind) ?? 0) + 1);
  const words = p.referenceTranscript?.words ?? [];
  const look = a.captionLook;
  return {
    projectId: p.id,
    name: p.name,
    durationS: r2(p.durationS),
    shots: det.length,
    shotS: r2(p.durationS / det.length),
    hookS: r2(det[0].endS - det[0].startS),
    styledCuts: !cuts.some((c) => c.cutIn) ? null : r2(cuts.filter((c) => c.cutIn && c.cutIn.kind !== 'cut').length / cuts.length),
    sameSetCuts: !cuts.some((c) => c.framingIn) ? null : r2(cuts.filter((c) => c.framingIn && c.framingIn.kind !== 'new').length / cuts.length),
    moving: !det.some((s) => s.camera || s.still) ? null : r2(det.filter((s) => s.still?.kind === 'move' || (s.camera && s.camera.kind !== 'static')).length / det.length),
    onScreenText: shots.length ? r2(shots.filter((s) => (s.onScreenText ?? '').trim()).length / shots.length) : 0,
    person: shots.length ? r2(shots.filter((s) => s.kind === 'worn' || s.kind === 'lifestyle').length / shots.length) : 0,
    mainKind: [...kinds.entries()].sort((x, y) => y[1] - x[1])[0]?.[0] ?? 'unknown',
    wordsPerS: p.durationS > 0 ? r2(words.length / p.durationS) : 0,
    captions: look ? `${look.look?.textPlate ? 'boxed' : look.look?.textOutline ? 'outlined' : 'plain'}, ${look.wordsPerCaption} word${look.wordsPerCaption === 1 ? '' : 's'} at a time` : null,
  };
}

type NumKey = 'durationS' | 'shots' | 'shotS' | 'hookS' | 'wordsPerS';
type ShareKey = 'styledCuts' | 'sameSetCuts' | 'moving' | 'onScreenText' | 'person';

const NUMBERS: { key: NumKey; label: string; unit: string }[] = [
  { key: 'durationS', label: 'length', unit: ' s' },
  { key: 'shots', label: 'shots', unit: '' },
  { key: 'shotS', label: 'mean shot length', unit: ' s' },
  { key: 'hookS', label: 'hook (first shot)', unit: ' s' },
  { key: 'wordsPerS', label: 'words said per second', unit: '' },
];
const SHARES: { key: ShareKey; label: string }[] = [
  { key: 'styledCuts', label: 'flash / whip cuts' },
  { key: 'sameSetCuts', label: 'punch-ins and jump cuts' },
  { key: 'moving', label: 'shots with a moving camera' },
  { key: 'onScreenText', label: 'shots with words on screen' },
  { key: 'person', label: 'shots with a person' },
];

/** Compare videos' traits: steady or varies, each. Pure. */
export function compareTraits(vs: VideoTraits[], L = STYLE_LIMITS): CreatorStyle {
  const traits: StyleTrait[] = [];
  for (const n of NUMBERS) {
    const xs = vs.map((v) => v[n.key]);
    const lo = Math.min(...xs);
    const hi = Math.max(...xs);
    // Nothing said in every video is steady too ("no voice").
    const steady = hi === 0 || (lo > 0 && hi / lo <= L.ratio);
    traits.push({ name: n.label, verdict: steady ? 'steady' : 'varies', values: xs, summary: hi === 0 ? `${n.label}: none` : `${n.label} ${r2(lo)}–${r2(hi)}${n.unit}` });
  }
  for (const s of SHARES) {
    const all = vs.map((v) => v[s.key]);
    // Not measured on some video (an older analysis): not judged.
    if (all.some((x) => x == null)) continue;
    const xs = all as number[];
    const lo = Math.min(...xs);
    const hi = Math.max(...xs);
    const steady = hi - lo <= L.share;
    const pct = (v: number) => `${Math.round(v * 100)}%`;
    traits.push({ name: s.label, verdict: steady ? 'steady' : 'varies', values: xs, summary: `${s.label}: ${lo === hi ? pct(lo) : `${pct(lo)}–${pct(hi)}`} (mean ${pct(mean(xs))})` });
  }
  for (const c of [{ key: 'mainKind' as const, label: 'main shot kind' }, { key: 'captions' as const, label: 'captions' }]) {
    const xs = vs.map((v) => v[c.key]);
    const counts = new Map<string, number>();
    for (const x of xs) counts.set(String(x ?? 'none'), (counts.get(String(x ?? 'none')) ?? 0) + 1);
    const [top, k] = [...counts.entries()].sort((a, b) => b[1] - a[1])[0];
    const steady = k / xs.length >= L.same;
    traits.push({ name: c.label, verdict: steady ? 'steady' : 'varies', values: xs, summary: steady ? `${c.label}: ${top.replace(/_/g, ' ')}` : `${c.label}: ${[...counts.keys()].join(' / ').replace(/_/g, ' ')}` });
  }
  const steady = traits.filter((t) => t.verdict === 'steady');
  const varies = traits.filter((t) => t.verdict === 'varies');
  const notes = [
    `Creator style, from ${vs.length} of their videos (measured).`,
    steady.length ? `STEADY in every video — keep it: ${steady.map((t) => t.summary).join('; ')}.` : 'Nothing measured stays the same across the videos.',
    varies.length ? `VARIES between videos — follow the reference: ${varies.map((t) => t.name).join(', ')}.` : '',
  ].filter(Boolean).join('\n');
  return { videos: vs.map((v) => ({ projectId: v.projectId, name: v.name })), traits, notes };
}

/** The style of 3–5 analysed Social projects of one brand. */
export async function creatorStyle(brandId: string, projectIds: string[]): Promise<CreatorStyle> {
  const ids = [...new Set(projectIds)];
  if (ids.length < STYLE_LIMITS.min || ids.length > STYLE_LIMITS.max) throw new Error(`Pick ${STYLE_LIMITS.min} to ${STYLE_LIMITS.max} videos of the same creator.`);
  const rows = await db
    .select({ id: socialProjects.id, name: socialProjects.name, durationS: socialProjects.durationS, analysis: socialProjects.analysis, referenceTranscript: socialProjects.referenceTranscript })
    .from(socialProjects)
    .where(and(eq(socialProjects.brandId, brandId), inArray(socialProjects.id, ids)));
  const traits = ids.map((id) => rows.find((r) => r.id === id)).map((r) => (r ? traitsOf(r) : null));
  const missing = ids.filter((_, i) => !traits[i]);
  if (missing.length) throw new Error(`Not analysed yet (or not found): ${missing.map((m) => m.slice(0, 8)).join(', ')}. Wait for the analysis to finish.`);
  return compareTraits(traits as VideoTraits[]);
}

const BLOCK_START = '[creator style]';
const BLOCK_END = '[/creator style]';

/** Put the style's notes into a template's notes, replacing an earlier creator-style block. */
export async function addStyleToTemplate(brandId: string, templateId: string, style: CreatorStyle): Promise<string> {
  const [t] = await db.select({ notes: socialTemplates.qcNotes }).from(socialTemplates).where(and(eq(socialTemplates.id, templateId), eq(socialTemplates.brandId, brandId)));
  if (!t) throw new Error('Template not found.');
  const old = t.notes ?? '';
  const i = old.indexOf(BLOCK_START);
  const j = old.indexOf(BLOCK_END);
  const rest = (i >= 0 && j > i ? old.slice(0, i) + old.slice(j + BLOCK_END.length) : old).trim();
  const notes = [rest, `${BLOCK_START}\n${style.notes}\n${BLOCK_END}`].filter(Boolean).join('\n\n');
  await db.update(socialTemplates).set({ qcNotes: notes }).where(eq(socialTemplates.id, templateId));
  return notes;
}
