import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { asc, eq, max, sql } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../db';
import { projects, runs, segments, socialProjects, socialTemplates } from '../db/schema';
import { run as ffmpeg } from '../render/ffmpeg';
import { localPath, save } from '../storage';
import { adaptTemplate, framingOfFrames, imageBlock, isMock, structured, viewsFromRun } from './analyze';
import { enqueueExport } from '../queue/editorOps';
import { createRunFromTemplate, referenceFrame } from './build';
import { track } from './background';
import { transcribe } from '../providers/transcribe';
import { adaptVoiceLines } from '../voice/adapt';
import { hasSpeech, isSong, linesFromWords } from '../voice/lines';
import { defaultVoiceFor } from '../voice/speak';
import { isNoVoice } from '../domain/voices';
import { withoutWarp, type TemplateShot } from './templateTypes';

/**
 * Social templates: a finished clone kept as a recipe, and reused with new
 * product photos.
 *
 * Saving reads the run as it stands — every shot's timing, camera lock,
 * on-screen text, clip edit and the instructions that made its frame and clip
 * — and the reference video it copied. Using one adapts those instructions to
 * the new product (Claude rewrites only what describes the product) and builds
 * a run in which every shot is a copied reference shot: the frame is the
 * reference video's own frame at that moment, redrawn with the new product.
 * That is what keeps a garment the reference's size, shape and drape (a
 * jersey drawn from words alone came out boxy, "like a child's").
 */

/** A frame of a video at `atS`, saved as a thumbnail. */
async function still(videoUrl: string, atS: number): Promise<string | null> {
  const file = localPath(videoUrl);
  if (!file) return null;
  const dir = await mkdtemp(path.join(os.tmpdir(), 'tpl-thumb-'));
  try {
    const out = path.join(dir, 't.jpg');
    await ffmpeg(['-ss', atS.toFixed(3), '-i', file, '-frames:v', '1', '-vf', 'scale=360:-2', '-q:v', '3', out]);
    return (await save({ data: await readFile(out), ext: 'jpg', key: `tpl-thumb|${videoUrl}|${atS}` })).url;
  } catch {
    return null;
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

const SOURCE_SYSTEM = `
A finished clone of a reference video is being saved as a template. For ONE
shot you get frames of the reference shot at several numbered moments, and the
clone's own start frame (and end frame, when it has one). Say:

  startMoment  the reference moment the clone's start frame recreates: same
               composition, product pose, hands and props (the product itself
               is a different one — ignore its colours and design)
  endMoment    the same for the clone's end frame; null when it has none
  sameStaging  true when the clone recreates the reference shot with only the
               product changed. FALSE when it stages the shot differently: a
               hand added or gone, a different action (a jersey turned front
               to back by a hand where the reference lets it hang and swing),
               a pose or view that none of the moments shows
  why          one sentence: for sameStaging false, what the clone does
               differently
`.trim();

const SourceModel = z.object({
  startMoment: z.number().int(),
  endMoment: z.number().int().nullable(),
  sameStaging: z.boolean(),
  why: z.string(),
});

/**
 * Which moments of the reference each shot of the clone was drawn from, and
 * whether the clone kept the reference's staging. The defaults guessed from
 * timing were wrong twice in one template: an end frame drawn from 0.47s was
 * saved as 0.12s, and a shot restaged on purpose (a hand turning the hanger)
 * would have been drawn from the reference's hanging jersey again.
 */
export async function sourceOfShot(referenceVideoUrl: string, seg: { startS: number; endS: number; frameUrl: string | null; endFrameUrl: string | null }) {
  const span = seg.endS - seg.startS;
  const moments = [0, 0.25, 0.5, 0.75, 1].map((p) => +(seg.startS + Math.min(span - 0.03, Math.max(0.03, span * p))).toFixed(3));
  if (isMock() || !seg.frameUrl) return null;
  const content: Parameters<typeof structured>[0]['content'] = [];
  for (const [i, at] of moments.entries()) {
    content.push({ type: 'text', text: `Reference moment ${i} (${at.toFixed(2)}s):` }, await imageBlock(await referenceFrame(referenceVideoUrl, at)));
  }
  content.push({ type: 'text', text: "The clone's start frame:" }, await imageBlock(seg.frameUrl));
  if (seg.endFrameUrl) content.push({ type: 'text', text: "The clone's end frame:" }, await imageBlock(seg.endFrameUrl));
  const out = await structured<z.infer<typeof SourceModel>>({ task: 'template-source', system: SOURCE_SYSTEM, content, format: SourceModel });
  const pick = (i: number | null) => (i == null ? null : moments[Math.min(moments.length - 1, Math.max(0, i))]);
  return { sceneAt: pick(out.startMoment)!, sceneEndAt: seg.endFrameUrl ? pick(out.endMoment ?? moments.length - 1) : null, sameStaging: out.sameStaging, why: out.why };
}

export async function saveTemplateFromProject(args: {
  projectId: string;
  name: string;
  description?: string | null;
  productKind?: string | null;
}): Promise<{ id: string }> {
  const [project] = await db.select().from(socialProjects).where(eq(socialProjects.id, args.projectId));
  if (!project) throw new Error('Social project not found');
  if (!project.runId) throw new Error('Create the video first: a template is saved from a finished run.');
  const [run] = await db.select().from(runs).where(eq(runs.id, project.runId));
  if (!run) throw new Error('Run not found');
  const segs = await db.select().from(segments).where(eq(segments.runId, run.id)).orderBy(asc(segments.index));
  if (!segs.length) throw new Error('The run has no shots.');
  if (segs.some((s) => !s.videoUrl)) throw new Error('Every shot needs its clip before the run can be a template.');

  const plan = (project.plan ?? {}) as { product?: string };

  const exampleProduct = [plan.product, project.productName, project.brief].filter(Boolean).join('\n');
  // The run's timeline is the reference's when every shot was kept in order
  // (no extras, none removed); then a shot's frame is copied from its own moment.
  const sameTimeline = Math.abs((run.audioSeconds ?? 0) - project.durationS) < 0.1;
  if (!sameTimeline) throw new Error('This run does not follow the reference video shot for shot (shots added or removed), so it cannot be a template yet.');

  // What each frame shows of the product, briefly — the part of the frame
  // instruction that changes with the product (templateFrameInstruction).
  const views = await viewsFromRun(
    segs.map((s, i) => ({
      index: i,
      instruction: s.frameSubject || s.framePrompt,
      endInstruction: s.endFrameUrl ? (s.endFramePrompt ?? null) : null,
      frameUrl: s.frameUrl,
      endFrameUrl: s.endFrameUrl,
    })),
  );
  // Where each shot's frames came from: a template run's own scene images, or
  // the reference moments (or the clone's own frames, for a shot restaged on purpose).
  const sources = await Promise.all(
    segs.map((s) => (s.sceneUrl ? Promise.resolve(null) : sourceOfShot(project.referenceVideoUrl, s).catch(() => null))),
  );
  const shots: TemplateShot[] = segs.map((s, i) => {
    const v = views.find((x) => x.index === i);
    const src = sources[i];
    const restaged = src ? !src.sameStaging : false;
    const own = s.sceneUrl ? { sceneUrl: s.sceneUrl, sceneEndUrl: s.sceneEndUrl } : restaged ? { sceneUrl: s.frameUrl, sceneEndUrl: s.endFrameUrl } : {};
    return {
      ...own,
      ...(restaged ? { qcNotes: `Staged differently from the reference on purpose: ${src!.why} New products are drawn from the example's own frames.` } : {}),
      framing: null,
      endFraming: null,
      index: i,
      startS: s.startS,
      endS: s.endS,
      genLength: s.genLength,
      sceneAt: src?.sceneAt ?? Math.min(s.endS - 0.05, s.startS + 0.06),
      endFrameToVideo: s.endFrameUrl ? s.endFrameToVideo : undefined,
      sceneEndAt: s.endFrameUrl ? (src?.sceneEndAt ?? Math.max(s.startS, s.endS - 0.45)) : null,
      view: v?.view ?? (s.frameSubject || s.framePrompt),
      endView: s.endFrameUrl ? (v?.endView ?? null) : null,
      motion: s.animationSubject || s.animationPrompt,
      cameraFixed: Boolean(s.cameraFixed),
      hasPerson: s.shotType === 'character',
      overlayText: s.overlayText,
      overlayStyle: s.overlayStyle ?? null,
      // A re-timing fits this run's vendor clip only; a new product's clip moves at other moments.
      post: s.post ? withoutWarp(s.post) : null,
    };
  });

  // The reference frame each shot copies, described: the framing the image
  // model must keep (it drifted into close-ups when only shown the frame).
  const stills = await Promise.all(
    shots.map(async (s) => ({
      index: s.index,
      // The picture each shot is really drawn from: its own scene, else the reference's moment.
      frameUrl: s.sceneUrl || (await referenceFrame(project.referenceVideoUrl, s.sceneAt)),
      endFrameUrl: s.sceneEndUrl || (s.sceneEndAt != null ? await referenceFrame(project.referenceVideoUrl, s.sceneEndAt) : null),
    })),
  );
  for (const f of await framingOfFrames(stills)) {
    const s = shots.find((x) => x.index === f.index)!;
    s.framing = f.framing || null;
    s.endFraming = f.endFraming || null;
  }

  // The preview is the run's export as the run is now: rendered first when
  // there is none or the clips changed since (lib/render/render.ts puts the
  // new file on this template when it is done).
  const [exported] = await db.select({ url: projects.exportUrl, at: projects.exportedAt }).from(projects).where(eq(projects.runId, run.id));
  const [{ lastEdit }] = await db.select({ lastEdit: max(segments.updatedAt) }).from(segments).where(eq(segments.runId, run.id));
  const fresh = Boolean(exported?.url && exported.at && (!lastEdit || lastEdit <= exported.at));
  if (!fresh) await enqueueExport(run.id).catch((err) => console.warn('[template] export for the preview:', err instanceof Error ? err.message : err));
  const preview = fresh ? exported!.url : null;
  const thumb = (preview && (await still(preview, Math.min(2.5, project.durationS / 4)))) || segs[0].frameUrl;

  const [row] = await db
    .insert(socialTemplates)
    .values({
      brandId: project.brandId,
      name: args.name.trim().slice(0, 120) || project.name,
      description: args.description?.trim() || null,
      productKind: args.productKind?.trim() || null,
      exampleProduct,
      sourceProjectId: project.id,
      sourceRunId: run.id,
      referenceVideoUrl: project.referenceVideoUrl,
      sourceUrl: project.sourceUrl,
      durationS: project.durationS,
      aspectRatio: project.aspectRatio,
      audioSource: project.audioSource,
      musicUrl: project.musicUrl,
      styleId: project.styleId,
      adKind: project.adKind,
      referenceTranscript: project.referenceTranscript,
      voiceLines: project.voiceLines,
      voiceId: project.voiceId,
      thumbnailUrl: thumb,
      previewUrl: preview,
      shots,
    })
    .returning({ id: socialTemplates.id });
  return { id: row.id };
}

/**
 * A project from a template: no download, no analysis. The instructions are
 * adapted to the product in the background, then the run is created; the page
 * follows `status` (adapting → created, or failed).
 */
export async function startFromTemplate(args: {
  templateId: string;
  brandId: string;
  name: string;
  productName: string;
  brief: string | null;
  attributes: string | null;
  photos: { url: string }[];
  imageProvider: string | null;
  videoProvider: string | null;
  /** From the one creator (/create); the template's own when left out. */
  adKind?: 'social' | 'ugc' | 'vsl';
  voiceId?: string | null;
  textMode?: 'onscreen' | 'captions' | 'none';
  talent?: string | null;
  productFacts?: string | null;
  /** The library product it is for. */
  productId?: string | null;
}): Promise<{ projectId: string }> {
  const [template] = await db.select().from(socialTemplates).where(eq(socialTemplates.id, args.templateId));
  if (!template) throw new Error('Template not found');
  const [project] = await db
    .insert(socialProjects)
    .values({
      brandId: args.brandId,
      name: args.name,
      productName: args.productName,
      brief: [args.attributes, args.brief].filter(Boolean).join('\n') || null,
      // A template's shots are copies of its reference's frames: it keeps their format.
      aspectRatio: template.aspectRatio,
      styleId: template.styleId,
      referenceVideoUrl: template.referenceVideoUrl,
      sourceUrl: template.sourceUrl,
      durationS: template.durationS,
      photos: args.photos,
      audioSource: template.audioSource,
      musicUrl: template.musicUrl,
      adKind: args.adKind ?? template.adKind,
      referenceTranscript: template.referenceTranscript,
      voiceId: args.voiceId ?? template.voiceId,
      ...(args.textMode ? { textMode: args.textMode } : {}),
      talent: args.talent ?? null,
      templateId: template.id,
      // What the user stated is a fact for the checks too (editable on the run page).
      productFacts: [args.productFacts, args.attributes, args.brief].filter(Boolean).join('\n') || null,
      productId: args.productId ?? null,
      status: 'adapting',
    })
    .returning({ id: socialProjects.id });

  // Not awaited: Claude and the frame extraction outlive the request. Tracked,
  // so a restart in the middle marks it interrupted instead of "adapting" for ever.
  track(project.id, async () => {
    try {
      const adapted = await adaptTemplate({
        exampleProduct: template.exampleProduct,
        shots: template.shots.map((s) => ({
          index: s.index,
          view: s.view,
          endView: s.endView,
          motion: s.motion,
          overlayText: s.overlayText,
          framing: s.framing ?? null,
          endFraming: s.endFraming ?? null,
          // What earlier clones of this shot got wrong (lib/social/lessons.ts, the user's notes).
          lessons: s.qcNotes?.trim() || null,
        })),
        productName: args.productName,
        brief: args.brief,
        attributes: args.attributes,
        facts: args.productFacts,
        photos: args.photos.map((p) => p.url),
      });
      await voiceFromTemplate(project.id, { ...template, adKind: args.adKind ?? template.adKind, voiceId: args.voiceId ?? template.voiceId }, {
        ...args,
        attributes: [args.productFacts, args.attributes].filter(Boolean).join('\n') || null,
      });
      await createRunFromTemplate(project.id, adapted, { imageProvider: args.imageProvider, videoProvider: args.videoProvider });
      // Counted once a video was really made from it (atomically: two at once both count).
      await db
        .update(socialTemplates)
        .set({ uses: sql`${socialTemplates.uses} + 1` })
        .where(eq(socialTemplates.id, template.id));
    } catch (err) {
      await db
        .update(socialProjects)
        .set({ status: 'failed', error: err instanceof Error ? err.message : String(err), updatedAt: new Date() })
        .where(eq(socialProjects.id, project.id));
    }
  });
  return { projectId: project.id };
}

/**
 * The template's spoken lines rewritten for this product, on the reference's
 * marks. A template saved before voices were kept has its reference written
 * down now; one whose reference has speech then reads our lines instead of
 * the reference's voice naming the example product.
 */
async function voiceFromTemplate(
  projectId: string,
  template: typeof socialTemplates.$inferSelect,
  args: { productName: string; brief: string | null; attributes: string | null },
): Promise<void> {
  try {
    let transcript = template.referenceTranscript;
    if (!transcript && template.audioSource === 'reference') {
      transcript = await transcribe(template.referenceVideoUrl);
      await db.update(socialTemplates).set({ referenceTranscript: transcript }).where(eq(socialTemplates.id, template.id));
    }
    if (!transcript || !hasSpeech(transcript.words)) return;
    // Social plays its reference's sound: no rewritten voiceover (see rewriteVoice).
    if (template.adKind === 'social' && template.audioSource === 'reference') return;
    // A song plays as it is: its lyrics are not a voiceover to rewrite.
    if (template.audioSource === 'reference' && isSong(transcript.text)) return;
    const base = template.voiceLines?.length ? template.voiceLines : linesFromWords(transcript.words);
    const lines = await adaptVoiceLines({
      lines: base.map((l) => ({ ...l, text: '' })),
      productName: args.productName,
      brief: args.brief,
      facts: args.attributes,
      kind: template.adKind,
      overlays: template.shots.map((sh) => ({ start: sh.startS, end: sh.endS, text: sh.overlayText ?? '' })),
    });
    await db
      .update(socialProjects)
      .set({
        referenceTranscript: transcript,
        voiceLines: lines,
        voiceId: template.voiceId ?? defaultVoiceFor(template.adKind),
        // Voice "None": our lines are kept but not read, and the reference's voice (the example product) is not played.
        ...(template.audioSource === 'reference' || template.audioSource === 'voice' ? { audioSource: isNoVoice(template.voiceId) ? ('none' as const) : ('voice' as const) } : {}),
        updatedAt: new Date(),
      })
      .where(eq(socialProjects.id, projectId));
  } catch (err) {
    // The template plays its reference's own voice: without new lines that voice
    // would name the example product in our ad — stop with the reason instead.
    if (template.audioSource === 'reference' && template.referenceTranscript && hasSpeech(template.referenceTranscript.words)) {
      throw new Error(`The template's voice could not be rewritten for this product (${err instanceof Error ? err.message : String(err)}). Try again, or pick another sound.`);
    }
    console.warn('[template] voice lines:', err instanceof Error ? err.message : err);
  }
}
