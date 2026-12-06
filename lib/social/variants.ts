import { z } from 'zod';
import { and, asc, eq, inArray, isNotNull, sql } from 'drizzle-orm';
import { db } from '../db';
import { characters, projects, runs, segments, socialProjects } from '../db/schema';
import { isMock, structured } from './analyze';
import { speakLines } from '../voice/speak';
import { bedSourceForProject } from '../voice/bed';
import { wordCount } from '../voice/lines';
import { enqueueExport } from '../queue/editorOps';
import { currentPriceSheet } from '../domain/priceSheet';

/**
 * A/B hook test: the same video with different openings.
 *
 * Every variant is its own run, made from a copy of the original: every shot's
 * frame and clip is the original's file, reused — nothing is generated again,
 * so nothing is paid twice. What changes is the opening only:
 *   - the first shot's on-screen text;
 *   - the first spoken line (read again; the other lines come from the voice
 *     cache, so only that one line is new);
 *   - optionally the first shot itself, redrawn from a new description — then
 *     that one frame is drawn and the variant stops at the frame review, like
 *     any run: its clip is made only after the user approves.
 * The original becomes "A"; variants are B, C… and share runs.variantGroup.
 */

export interface HookIdea {
  /** On-screen text of the first shot (empty when the video has none). */
  overlay: string;
  /** The first spoken line (empty when the video has no voice). */
  line: string;
  /** A different first picture, described (used only when redrawing the first shot). */
  firstShot: string;
  /** Why it might work: the angle it tries. */
  angle: string;
}

export interface VariantInput {
  overlay?: string | null;
  line?: string | null;
  /** Redraw the first shot from this description (one frame + one clip, after approval). */
  redrawFirstShot?: string | null;
}

const LABELS = 'ABCDEFGHIJ';
export const MAX_VARIANTS = 5;

/** The opening as it stands: the first shot's text and the first spoken line. */
export async function currentHook(runId: string): Promise<{ overlay: string; line: string; firstShot: string; segmentId: string | null; voiced: boolean }> {
  const [run] = await db.select({ voiceLines: runs.voiceLines }).from(runs).where(eq(runs.id, runId));
  const [first] = await db.select().from(segments).where(eq(segments.runId, runId)).orderBy(asc(segments.index)).limit(1);
  const lines = run?.voiceLines ?? [];
  const firstLine = lines.find((l) => l.text.trim());
  return {
    overlay: first?.overlayText ?? '',
    line: firstLine?.text ?? '',
    firstShot: first?.frameSubject || first?.framePrompt || '',
    segmentId: first?.id ?? null,
    voiced: lines.length > 0,
  };
}

const Ideas = z.object({
  hooks: z.array(z.object({ overlay: z.string(), line: z.string(), firstShot: z.string(), angle: z.string() })),
});

const SYSTEM = `
You write alternative OPENINGS (hooks) for a finished short video ad, to A/B
test which first 1–3 seconds stops the scroll best. Only the opening changes;
the rest of the video stays exactly as it is, so each hook must lead naturally
into the same second shot and the same rest of the script.

For each hook give:
- overlay: the first shot's on-screen text (same length as the current one, ±20%;
  empty if the current one is empty),
- line: the first spoken line (same word budget as the current one; empty if
  the video has no voice),
- firstShot: a one-sentence description of a different first picture that
  fits the new hook (used only if the user chooses to redraw the first shot),
- angle: two to five words naming the angle (curiosity, pain point, social
  proof, bold claim, question, before/after…).
Each hook tries a DIFFERENT angle. Only true claims about the product; no
prices, discounts or results that are not given; no emoji or hashtags in the
spoken line.
`.trim();

/** Suggestions for the opening, each a different angle. Nothing is generated yet. */
export async function suggestHooks(runId: string, n: number): Promise<HookIdea[]> {
  const count = Math.min(Math.max(1, n), MAX_VARIANTS);
  const now = await currentHook(runId);
  const [run] = await db.select({ name: runs.name, script: runs.script, brief: runs.brief }).from(runs).where(eq(runs.id, runId));
  const [project] = await db
    .select({ productName: socialProjects.productName, facts: socialProjects.productFacts, adKind: socialProjects.adKind })
    .from(socialProjects)
    .where(eq(socialProjects.runId, runId));
  if (isMock()) {
    return Array.from({ length: count }, (_, i) => ({
      overlay: now.overlay ? `${now.overlay} (${LABELS[i + 1]})` : '',
      line: now.line ? `Hook ${LABELS[i + 1]}: ${now.line}` : '',
      firstShot: `${now.firstShot} — alternative ${i + 1}`.trim(),
      angle: ['curiosity', 'pain point', 'social proof', 'bold claim', 'question'][i % 5],
    }));
  }
  const out = await structured<z.infer<typeof Ideas>>({
    task: 'variants',
    system: SYSTEM,
    format: Ideas,
    content: [
      {
        type: 'text',
        text:
          `PRODUCT: ${project?.productName ?? run?.name ?? ''}\nAD KIND: ${project?.adKind ?? 'social'}\n` +
          (project?.facts ? `PRODUCT FACTS (true):\n${project.facts}\n` : '') +
          (run?.brief ? `BRIEF:\n${run.brief}\n` : '') +
          `\nCURRENT OPENING:\n- overlay: ${JSON.stringify(now.overlay)}\n- line: ${JSON.stringify(now.line)} (word budget ${wordCount(now.line) || 0})\n- first picture: ${JSON.stringify(now.firstShot.slice(0, 400))}\n` +
          `\nTHE REST OF THE SCRIPT (unchanged):\n${(run?.script ?? '').slice(0, 1500)}\n\nWrite ${count} hooks.`,
      },
    ],
  });
  return out.hooks.slice(0, count).map((h) => ({ overlay: now.overlay ? h.overlay : '', line: now.voiced ? h.line : '', firstShot: h.firstShot, angle: h.angle }));
}

/** What a variant costs: nothing reused costs; a redrawn first shot is one frame and one clip of its length. */
export async function variantEstimate(runId: string, redraw: boolean): Promise<number> {
  if (!redraw) return 0;
  const [first] = await db.select().from(segments).where(eq(segments.runId, runId)).orderBy(asc(segments.index)).limit(1);
  if (!first) return 0;
  const [run] = await db.select({ imageProvider: runs.imageProvider, videoProvider: runs.videoProvider }).from(runs).where(eq(runs.id, runId));
  const prices = currentPriceSheet(run ?? {});
  const frames = first.sceneEndUrl ? 2 : 1;
  return +((frames * (prices.replicaImageUsd ?? prices.imageUsd) + first.genLength * prices.videoUsdPerSec) * prices.markup).toFixed(3);
}

/** The runs of a test, the original first ("A"). */
export async function variantsOf(runId: string) {
  const [run] = await db.select({ group: runs.variantGroup }).from(runs).where(eq(runs.id, runId));
  const group = run?.group ?? runId;
  return db
    .select({ id: runs.id, name: runs.name, status: runs.status, label: runs.variantLabel, hook: runs.variantHook, createdAt: runs.createdAt })
    .from(runs)
    .where(eq(runs.variantGroup, group))
    .orderBy(asc(runs.variantLabel));
}

/**
 * Make the variants. Answers with the new run ids. Reading a new first line
 * calls the voice service (one line each); a redrawn first shot is drawn by
 * the worker and stops at the frame review.
 */
export async function createVariants(runId: string, inputs: VariantInput[], createdBy: string | null): Promise<{ ids: string[] }> {
  const [source] = await db.select().from(runs).where(eq(runs.id, runId));
  if (!source) throw new Error('Run not found');
  if (source.voiceId !== 'social') throw new Error('Hook variants are made from videos built from a reference (Video Ads).');
  if (!['ready', 'awaiting_frame_review'].includes(source.status)) {
    throw new Error('Make variants from a finished video (or one whose frames are waiting for review).');
  }
  const wanted = inputs.filter((v) => (v.overlay ?? '').trim() || (v.line ?? '').trim() || (v.redrawFirstShot ?? '').trim()).slice(0, MAX_VARIANTS);
  if (!wanted.length) throw new Error('Write at least one opening.');

  const now = await currentHook(runId);
  const group = source.variantGroup ?? source.id;
  // The original is "A" of its own test.
  if (!source.variantGroup) {
    await db
      .update(runs)
      .set({ variantGroup: group, variantLabel: 'A', variantHook: (now.overlay || now.line).slice(0, 300) || null })
      .where(eq(runs.id, source.id));
  }
  const taken = new Set((await variantsOf(runId)).map((v) => v.label));
  const [project] = await db.select().from(projects).where(eq(projects.runId, runId));
  const [social] = await db.select().from(socialProjects).where(eq(socialProjects.runId, runId));
  const segs = await db.select().from(segments).where(eq(segments.runId, runId)).orderBy(asc(segments.index));
  const chars = await db.select().from(characters).where(eq(characters.runId, runId));

  const ids: string[] = [];
  for (const v of wanted) {
    const label = [...LABELS].find((l) => !taken.has(l));
    if (!label) break;
    taken.add(label);
    const redraw = (v.redrawFirstShot ?? '').trim();
    const overlay = (v.overlay ?? '').trim();
    const line = (v.line ?? '').trim();

    // The run: a copy, its own name and status. Nothing of the original's review or share carries over.
    const {
      id: _id,
      createdAt: _c,
      updatedAt: _u,
      shareToken: _s,
      review: _r,
      actualUsd: _a,
      plannerUsd: _p,
      ...rest
    } = source;
    void _id; void _c; void _u; void _s; void _r; void _a; void _p;
    const cost = await variantEstimate(runId, Boolean(redraw));
    const [copy] = await db
      .insert(runs)
      .values({
        ...rest,
        name: `${source.name.replace(/ · Hook [A-J]$/, '')} · Hook ${label}`,
        status: redraw ? 'approved_plan' : source.status === 'ready' ? 'ready' : 'awaiting_frame_review',
        estimate: { lines: [{ label: redraw ? 'First shot redrawn: 1 frame + 1 clip' : 'Opening only — every shot reused', usd: cost }], total: cost },
        error: null,
        startedAt: new Date(),
        finishedAt: redraw ? null : new Date(),
        variantGroup: group,
        variantLabel: label,
        variantHook: (overlay || line || redraw).slice(0, 300),
        createdBy,
      })
      .returning({ id: runs.id });
    ids.push(copy.id);

    if (chars.length) await db.insert(characters).values(chars.map(({ id: _x, runId: _y, ...c }) => (void _x, void _y, { ...c, runId: copy.id })));
    await db.insert(segments).values(
      segs.map(({ id: _x, runId: _y, updatedAt: _z, ...s }, i) => {
        void _x; void _y; void _z;
        if (i !== 0) return { ...s, runId: copy.id };
        return {
          ...s,
          runId: copy.id,
          overlayText: overlay ? overlay : s.overlayText,
          ...(redraw
            ? {
                // Only this frame is drawn again (approved_plan draws what is missing, then stops for review).
                frameSubject: redraw,
                framePrompt: redraw,
                frameUrl: null,
                endFrameUrl: null,
                videoUrl: null,
                rawVideoUrl: null,
                frameQc: null,
                qc: null,
                frameHistory: [],
                videoHistory: [],
                state: 'planned',
                attempts: 0,
                error: null,
              }
            : {}),
        };
      }),
    );
    if (project) {
      const { id: _x, runId: _y, exportUrl: _e, exportedAt: _t, exportSpeed: _sp, updatedAt: _z, ...p } = project;
      void _x; void _y; void _e; void _t; void _sp; void _z;
      await db.insert(projects).values({ ...p, runId: copy.id }).onConflictDoNothing();
    }
    if (social) {
      const { id: _x, createdAt: _c2, updatedAt: _u2, ...sp } = social;
      void _x; void _c2; void _u2;
      await db.insert(socialProjects).values({ ...sp, name: `${social.name} · Hook ${label}`, runId: copy.id, createdBy });
    }

    // A new first line: read again (the rest come from the voice cache), and the run's sound replaced.
    if (line && source.voiceLines?.length && source.voiceLinesVoiceId) {
      const at = source.voiceLines.findIndex((l) => l.text.trim());
      const lines = source.voiceLines.map((l, i) => ({ start: l.start, end: l.end, ref: l.ref, text: i === at ? line : l.text }));
      const { audioUrl, placed, words } = await speakLines({ lines, voiceId: source.voiceLinesVoiceId, seconds: source.audioSeconds ?? Math.max(...lines.map((l) => l.end)), bed: social ? await bedSourceForProject(social) : null });
      await db
        .update(runs)
        .set({ audioUrl, voiceLines: placed, ...(source.words?.length ? { words } : {}), script: placed.map((l) => l.text).filter(Boolean).join(' '), updatedAt: new Date() })
        .where(eq(runs.id, copy.id));
    }
    // Nothing to draw: export it (free, local) so it can be watched and compared.
    if (!redraw && source.status === 'ready') await enqueueExport(copy.id).catch(() => {});
  }
  return { ids };
}

/** How many variants each run's test has (for the library badge). */
export async function variantCounts(runIds: string[]): Promise<Record<string, { group: string; label: string; count: number }>> {
  if (!runIds.length) return {};
  const rows = await db
    .select({ id: runs.id, group: runs.variantGroup, label: runs.variantLabel })
    .from(runs)
    .where(and(inArray(runs.id, runIds), isNotNull(runs.variantGroup)));
  const groups = [...new Set(rows.map((r) => r.group!))];
  const counts = groups.length
    ? await db
        .select({ group: runs.variantGroup, n: sql<number>`count(*)::int` })
        .from(runs)
        .where(inArray(runs.variantGroup, groups))
        .groupBy(runs.variantGroup)
    : [];
  return Object.fromEntries(rows.map((r) => [r.id, { group: r.group!, label: r.label ?? '?', count: counts.find((c) => c.group === r.group)?.n ?? 1 }]));
}
