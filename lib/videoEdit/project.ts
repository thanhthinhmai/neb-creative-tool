import { createHash, randomUUID } from 'node:crypto';
import { and, eq, inArray, lt } from 'drizzle-orm';
import { db } from '../db';
import { chatModel } from '../anthropic';
import { conversations, editProjects, runs } from '../db/schema';
import { transcribe } from '../providers/transcribe';
import { detectShots } from '../social/video';
import { localPath, save } from '../storage';
import { aspectOf, buildPreview, probeVideo } from './build';
import type { EditHistoryEntry, EditShot, EditState } from './types';

/**
 * An uploaded video becomes an edit: the file is stored as it came, cut into
 * shots where the picture cuts (lib/social/video.ts), its words written down
 * (ElevenLabs, when it has sound), and a run made for the editor and the
 * render to read. Analysing takes a minute, so it runs after the upload
 * answers; the page follows `status`.
 */

const HISTORY = 30;
const active = new Set<string>();

export const newShotId = () => randomUUID().slice(0, 8);

export async function createEdit(args: { brandId: string; name: string; video: Buffer; ext: string; createdBy?: string | null }): Promise<string> {
  const digest = createHash('sha256').update(args.video).digest('hex');
  const source = await save({ data: args.video, ext: args.ext, key: `edit-source|${digest}` });
  const [row] = await db
    .insert(editProjects)
    .values({ brandId: args.brandId, name: args.name, status: 'processing', createdBy: args.createdBy ?? null, state: null })
    .returning({ id: editProjects.id });
  active.add(row.id);
  void analyse(row.id, args.brandId, args.name, source.url, args.createdBy ?? null)
    .catch(async (err) => {
      await db
        .update(editProjects)
        .set({ status: 'failed', error: err instanceof Error ? err.message : String(err), updatedAt: new Date() })
        .where(eq(editProjects.id, row.id));
    })
    .finally(() => active.delete(row.id));
  return row.id;
}

async function analyse(id: string, brandId: string, name: string, sourceUrl: string, createdBy: string | null): Promise<void> {
  const file = localPath(sourceUrl)!;
  const info = await probeVideo(file);
  if (info.durationS < 0.5) throw new Error('The video is shorter than half a second.');
  const { shots } = await detectShots(file, `edit|${sourceUrl}`);
  let words: EditState['words'] = [];
  if (info.hasAudio) {
    // Not fatal: without the words the edit still works, only captions and "what is said" are missing.
    words = await transcribe(sourceUrl)
      .then((t) => t.words)
      .catch((err) => {
        console.warn(`[edit] transcript of ${id}: ${err instanceof Error ? err.message : err}`);
        return [];
      });
  }
  const aspectRatio = aspectOf(info.width, info.height);
  const state: EditState = {
    version: 1,
    sourceUrl,
    width: info.width,
    height: info.height,
    durationS: info.durationS,
    hasAudio: info.hasAudio,
    aspectRatio,
    words,
    shots: (shots.length ? shots : [{ startS: 0, endS: info.durationS }]).map((s): EditShot => ({ id: newShotId(), from: s.startS, to: Math.min(s.endS, info.durationS), speed: 1 })),
    captions: { on: false, preset: null },
    audio: { volume: 1 },
  };
  const ready = { state: 'ready' };
  const [run] = await db
    .insert(runs)
    .values({
      brandId,
      name,
      script: words.map((w) => w.word).join(' ') || name,
      characterStyleId: 'hyper-realism',
      explainerOverride: 'hyper-realism',
      voiceId: 'upload',
      // Who uploaded it: Videos › "Only mine" and who may rename or delete it.
      createdBy,
      speed: 1,
      aspectRatio,
      mode: 'full_auto',
      // Finished as far as the worker is concerned: it never claims a ready run.
      status: 'ready',
      stages: { planning: ready, voiceover: ready, images: ready, videos: ready, building_editor: ready, opening_editor: ready },
    })
    .returning({ id: runs.id });
  const [convo] = await db.insert(conversations).values({ brandId, model: chatModel(), title: `Edit · ${name}`.slice(0, 120) }).returning({ id: conversations.id });
  await db.update(editProjects).set({ state, runId: run.id, conversationId: convo.id, updatedAt: new Date() }).where(eq(editProjects.id, id));
  await buildPreview(id);
  await db.update(editProjects).set({ status: 'ready', error: null, updatedAt: new Date() }).where(eq(editProjects.id, id));
}

/** Edits left "processing" by a restart, marked failed so they can be deleted. */
export async function reapStaleEdits(brandId: string): Promise<void> {
  const rows = await db
    .select({ id: editProjects.id })
    .from(editProjects)
    .where(and(eq(editProjects.brandId, brandId), eq(editProjects.status, 'processing'), lt(editProjects.updatedAt, new Date(Date.now() - 5 * 60_000))));
  const stale = rows.map((r) => r.id).filter((id) => !active.has(id));
  if (stale.length) {
    await db
      .update(editProjects)
      .set({ status: 'failed', error: 'Interrupted: the app restarted while the video was being analysed. Upload it again.' })
      .where(inArray(editProjects.id, stale));
  }
}

export async function loadEdit(id: string) {
  const [p] = await db.select().from(editProjects).where(eq(editProjects.id, id));
  return p ?? null;
}

/**
 * Change the state through `change` (which may throw to refuse), keeping the
 * state before it for undo. Returns the new state. The run is rebuilt later
 * (buildPreview), once per chat turn, not once per tool call.
 */
export async function changeState(id: string, what: string, change: (s: EditState) => void): Promise<EditState> {
  const p = await loadEdit(id);
  if (!p?.state) throw new Error('This edit has no video yet.');
  const before = structuredClone(p.state);
  const next = structuredClone(p.state);
  change(next);
  if (!next.shots.length) throw new Error('That would remove every shot: keep at least one.');
  const history: EditHistoryEntry[] = [...(p.history ?? []), { at: new Date().toISOString(), what, state: before }].slice(-HISTORY);
  await db.update(editProjects).set({ state: next, history, updatedAt: new Date() }).where(eq(editProjects.id, id));
  return next;
}

/** Put back the state before the last change. Returns what was undone, or null when there is nothing to undo. */
export async function undoLast(id: string): Promise<string | null> {
  const p = await loadEdit(id);
  const last = p?.history?.[p.history.length - 1];
  if (!p || !last) return null;
  await db
    .update(editProjects)
    .set({ state: last.state, history: p.history.slice(0, -1), updatedAt: new Date() })
    .where(eq(editProjects.id, id));
  return last.what;
}
