import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { eq } from 'drizzle-orm';
import { db } from '../db';
import { runs } from '../db/schema';
import { localPath } from '../storage';
import { run as ffmpeg } from '../render/ffmpeg';
import { keyChain, keyedFetch } from '../keys';

/**
 * Speech-to-text of a sound file (ElevenLabs Scribe): the words said, with
 * their times. Needs the speech_to_text permission on ELEVENLABS_API_KEY.
 */
export async function transcribe(url: string): Promise<{ text: string; words: { word: string; start: number; end: number }[] }> {
  if (!keyChain('ELEVENLABS_API_KEY').length) throw new Error('ELEVENLABS_API_KEY is not set. Add it on the Accounts page.');
  const file = localPath(url);
  if (!file) throw new Error(`"${url}" is not a local file.`);
  // A video is sent as its sound only: a fraction of the upload.
  if (/\.(mp4|mov|webm|mkv)$/i.test(file)) {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'stt-'));
    try {
      const audio = path.join(dir, 'sound.m4a');
      await ffmpeg(['-i', file, '-vn', '-ac', '1', '-c:a', 'aac', '-b:a', '96k', audio]);
      return await transcribeFile(audio);
    } finally {
      await rm(dir, { recursive: true, force: true }).catch(() => {});
    }
  }
  return transcribeFile(file);
}

async function transcribeFile(file: string): Promise<{ text: string; words: { word: string; start: number; end: number }[] }> {
  const bytes = await readFile(file);
  const { res } = await keyedFetch('ELEVENLABS_API_KEY', (key, f) => {
    const form = new FormData();
    form.append('model_id', 'scribe_v1');
    form.append('file', new Blob([bytes]), path.basename(file));
    return f('https://api.elevenlabs.io/v1/speech-to-text', { method: 'POST', headers: { 'xi-api-key': key }, body: form });
  });
  const body = (await res.json().catch(() => ({}))) as {
    text?: string;
    words?: { text: string; start: number; end: number; type: string }[];
    detail?: { message?: string };
  };
  if (!res.ok) throw new Error(`Speech-to-text failed (${res.status}): ${body.detail?.message ?? 'no detail'}`);
  return {
    text: (body.text ?? '').trim(),
    words: (body.words ?? []).filter((w) => w.type === 'word').map((w) => ({ word: w.text, start: w.start, end: w.end })),
  };
}

/** Write down what the run's sound says. Returns the error instead of throwing. */
export async function transcribeRunSound(runId: string): Promise<string | null> {
  const [run] = await db.select({ audioUrl: runs.audioUrl }).from(runs).where(eq(runs.id, runId));
  if (!run?.audioUrl) return 'This run has no sound yet.';
  try {
    const t = await transcribe(run.audioUrl);
    await db
      .update(runs)
      .set({ soundTranscript: { ...t, at: new Date().toISOString() }, updatedAt: new Date() })
      .where(eq(runs.id, runId));
    return null;
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
}
