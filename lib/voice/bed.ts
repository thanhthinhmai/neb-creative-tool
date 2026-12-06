import { eq } from 'drizzle-orm';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { db } from '../db';
import { socialTemplates } from '../db/schema';
import { run as ffmpeg } from '../render/ffmpeg';
import { decodeStereo, referenceBed, speakingLevel, type BedLevels } from '../render/separate';
import { localPath } from '../storage';
import { EXTRA_SCENE_SECONDS, referenceTrackArgs, spansFor, type Span } from '../social/timeline';

/**
 * The reference's music under our voice (UGC rule: the reference's music plus
 * our UGC voice — memory audio-by-kind). The reference track is split
 * (lib/render/separate.ts), its voice dropped, and what is left — the bed,
 * with the reference's own ducking — follows our timeline (the kept shots) and
 * sits under our voice at the reference's own balance: the bed is raised or
 * lowered by exactly what takes the reference's voice to ours.
 *
 * Only where there is a bed worth keeping (levels.hasBed: music that plays most
 * of the time at a level one hears — not room tone). A music track the user
 * chose wins (it goes in at the export as before). SOCIAL_REFERENCE_BED=off
 * turns this off.
 */

export interface BedSource {
  /** The reference video (or its sound) on disk. */
  file: string;
  /** Our timeline against the reference's; null = the reference's own from its start. */
  spans: Span[] | null;
}

export const referenceBedOn = () => (process.env.SOCIAL_REFERENCE_BED ?? '').trim().toLowerCase() !== 'off';

/** Highest and lowest the bed is moved to match our voice. */
const MAX_GAIN_DB = 18;

type ProjectLike = {
  audioSource: string;
  musicUrl: string | null;
  referenceVideoUrl: string | null;
  plan?: unknown;
  analysis?: unknown;
};

/**
 * Where a project's bed comes from, or null (the user chose music, or this is off).
 * `spans` given: our timeline as the caller already has it; else read from the plan.
 */
export function bedSourceFor(p: ProjectLike, spans?: Span[] | null): BedSource | null {
  if (!referenceBedOn() || p.musicUrl || p.audioSource !== 'voice' || !p.referenceVideoUrl) return null;
  const file = localPath(p.referenceVideoUrl);
  if (!file) return null;
  if (spans !== undefined) return { file, spans };
  return { file, spans: planSpans(p) };
}

/**
 * A saved project's bed, for a sound made again after the run (an edited line, a
 * hook variant): a template's project plays the template's reference from its start.
 */
export async function bedSourceForProject(p: ProjectLike & { templateId?: string | null }): Promise<BedSource | null> {
  if (!p.templateId) return bedSourceFor(p);
  const [t] = await db
    .select({ referenceVideoUrl: socialTemplates.referenceVideoUrl, musicUrl: socialTemplates.musicUrl })
    .from(socialTemplates)
    .where(eq(socialTemplates.id, p.templateId));
  if (!t) return null;
  return bedSourceFor({ audioSource: p.audioSource, musicUrl: p.musicUrl ?? t.musicUrl, referenceVideoUrl: t.referenceVideoUrl }, null);
}

/** The clone's timeline from its plan (kept shots, accepted extras), or null. */
function planSpans(p: ProjectLike): Span[] | null {
  const plan = p.plan as { shots?: { refIndex: number }[]; extraScenes?: { afterRefIndex: number }[]; skipped?: number[]; includedExtras?: number[] } | null;
  const detected = ((p.analysis as { detected?: { index: number; startS: number; endS: number }[] } | null)?.detected ?? []);
  if (!plan?.shots?.length || !detected.length) return null;
  const skipped = new Set(plan.skipped ?? []);
  const included = new Set(plan.includedExtras ?? []);
  const pieces: { seconds: number; refStart: number | null; refEnd: number | null }[] = [];
  for (const shot of plan.shots) {
    const ref = detected.find((d) => d.index === shot.refIndex);
    if (!ref || skipped.has(shot.refIndex)) continue;
    pieces.push({ seconds: ref.endS - ref.startS, refStart: ref.startS, refEnd: ref.endS });
    (plan.extraScenes ?? []).forEach((x, i) => {
      if (included.has(i) && x.afterRefIndex === shot.refIndex) pieces.push({ seconds: EXTRA_SCENE_SECONDS, refStart: null, refEnd: null });
    });
  }
  return pieces.length ? spansFor(pieces) : null;
}

export interface BedMix {
  /** True when a bed went under the voice. */
  mixed: boolean;
  levels: BedLevels | null;
  gainDb: number | null;
  /** Why not, or what was done, in a line. */
  note: string;
}

/**
 * `voiceFile` (our read, loudness-normalised) with the reference's bed under
 * it, written to `out`. Not mixed (and `out` not written) when the reference
 * has no bed or no voice to match levels against.
 */
export async function mixBed(voiceFile: string, seconds: number, bed: BedSource, out: string): Promise<BedMix> {
  const ref = await referenceBed(bed.file);
  const L = ref.levels;
  if (!L.hasBed) return { mixed: false, levels: L, gainDb: null, note: `no music bed in the reference (plays ${Math.round(L.coverage * 100)}% of the time, ${L.bedVsVoiceDb ?? '?'} dB under its voice)` };
  const ours = speakingLevel(await decodeStereo(voiceFile));
  // The reference's voice → ours: the same move for the bed keeps the reference's balance.
  // A reference without a voice (music only): the bed 14 dB under our voice, a usual ad mix.
  const gain = ours == null ? 0 : L.voiceDb != null ? ours - L.voiceDb : ours - 14 - L.bedUnderVoiceDb;
  const gainDb = +Math.max(-MAX_GAIN_DB, Math.min(MAX_GAIN_DB, gain)).toFixed(1);
  const dir = await mkdtemp(path.join(os.tmpdir(), 'voice-bed-'));
  try {
    const track = path.join(dir, 'bed.m4a');
    await ffmpeg(referenceTrackArgs(localPath(ref.bedUrl)!, seconds, bed.spans, track));
    const total = seconds.toFixed(3);
    await ffmpeg([
      '-i', voiceFile, '-i', track,
      '-filter_complex',
      `[1:a]aresample=44100,aformat=channel_layouts=stereo,volume=${gainDb}dB[b];` +
        `[0:a]aresample=44100,aformat=channel_layouts=stereo[v];` +
        `[v][b]amix=inputs=2:normalize=0:duration=first,apad=whole_dur=${total},atrim=0:${total},alimiter=limit=0.89:level=false[out]`,
      '-map', '[out]', '-ar', '44100', '-c:a', 'aac', '-b:a', '192k', out,
    ]);
    const rel = L.bedVsVoiceDb == null ? 'no voice in the reference to match' : L.bedVsVoiceDb <= 0 ? `${-L.bedVsVoiceDb} dB under the voice` : `${L.bedVsVoiceDb} dB over the voice`;
    return { mixed: true, levels: L, gainDb, note: `the reference's music under our voice (${rel}, as in the reference)` };
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}
