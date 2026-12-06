import { eq } from 'drizzle-orm';
import { db } from '../db';
import { socialProjects } from '../db/schema';
import { transcribe } from '../providers/transcribe';
import type { DetectedShot } from '../social/video';
import { adaptVoiceLines, type AdKind } from './adapt';
import { hasSpeech, isSong, linesFromWords } from './lines';
import { defaultVoiceFor } from './speak';
import { isNoVoice } from '../domain/voices';

/**
 * The voice of a project made from a reference video: what the reference
 * says, written down once, and our lines in its places, rewritten whenever
 * the plan is. Not fatal: a project without them keeps the reference's sound
 * as before, and the page offers to try again.
 */

type Shot = { refIndex: number; overlayText?: string };

/** Our lines for the project's plan, from the reference's transcript. */
export async function rewriteVoice(id: string): Promise<void> {
  const [p] = await db.select().from(socialProjects).where(eq(socialProjects.id, id));
  if (!p?.referenceTranscript || !hasSpeech(p.referenceTranscript.words)) return;
  // A song: its music stays, and nothing reads its lyrics over it.
  if (isSong(p.referenceTranscript.text)) return;
  // Social plays the reference's own sound, never a rewritten voiceover: its words
  // are mostly a song's lyrics the transcript does not label (Avalanche / Navy, 2026-11-23).
  if (p.adKind === 'social') return;
  const detected = ((p.analysis as { detected?: DetectedShot[] } | null)?.detected ?? []);
  const shots = ((p.plan as { shots?: Shot[] } | null)?.shots ?? []);
  const overlays = shots.flatMap((s) => {
    const d = detected.find((x) => x.index === s.refIndex);
    return d && s.overlayText ? [{ start: d.startS, end: d.endS, text: s.overlayText }] : [];
  });
  const lines = await adaptVoiceLines({
    lines: linesFromWords(p.referenceTranscript.words),
    productName: p.productName,
    brief: p.brief,
    facts: p.productFacts,
    kind: p.adKind as AdKind,
    overlays,
  });
  await db
    .update(socialProjects)
    .set({
      voiceLines: lines,
      // The reference's own voice names its own product: once our lines exist
      // they are what the clone says, unless the user already chose a sound.
      // Voice "None": the lines are kept (a voice can be picked later) but nothing reads them, and
      // the reference's own voice (naming its product) is not kept either: silent, or the user's music.
      ...(p.voiceLines == null && p.audioSource === 'reference' ? { audioSource: isNoVoice(p.voiceId) ? ('none' as const) : ('voice' as const) } : {}),
      voiceId: p.voiceId ?? defaultVoiceFor(p.adKind),
      updatedAt: new Date(),
    })
    .where(eq(socialProjects.id, id));
}

/** Write down what the reference says. Returns the error instead of throwing. */
export async function transcribeReference(id: string): Promise<string | null> {
  const [p] = await db.select({ url: socialProjects.referenceVideoUrl }).from(socialProjects).where(eq(socialProjects.id, id));
  if (!p?.url) return 'No reference video.';
  try {
    const t = await transcribe(p.url);
    await db.update(socialProjects).set({ referenceTranscript: t, updatedAt: new Date() }).where(eq(socialProjects.id, id));
    return null;
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
}

/** Both, after an analysis: never fails the project. */
export async function prepareVoice(id: string): Promise<void> {
  const [p] = await db.select({ t: socialProjects.referenceTranscript }).from(socialProjects).where(eq(socialProjects.id, id));
  if (!p?.t) {
    const error = await transcribeReference(id);
    if (error) console.warn(`[voice] transcript of project ${id}: ${error}`);
  }
  await rewriteVoice(id).catch((err) => console.warn(`[voice] lines of project ${id}:`, err instanceof Error ? err.message : err));
  // Captions follow our AI voice only. Without one (a reference with no speech, a song) they would
  // show nothing: the reference's on-screen text instead, as the wizard does when the sound changes.
  const [after] = await db.select({ audioSource: socialProjects.audioSource, textMode: socialProjects.textMode }).from(socialProjects).where(eq(socialProjects.id, id));
  if (after && after.audioSource !== 'voice' && after.textMode === 'captions') {
    await db.update(socialProjects).set({ textMode: 'onscreen', updatedAt: new Date() }).where(eq(socialProjects.id, id));
  }
}
