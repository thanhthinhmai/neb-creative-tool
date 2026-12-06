import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { getVoice } from '../domain/voices';
import { charactersToWords, DEFAULT_MODEL } from '../providers/elevenlabs';
import { probeDuration, run as ffmpeg } from '../render/ffmpeg';
import { loadCached, localPath, save } from '../storage';
import type { PlacedLine, TimedWord, VoiceLine } from './lines';
import { keyChain } from '../keys';
import { voiceFetch } from './accountVoices';
import { mixBed, type BedMix, type BedSource } from './bed';

/**
 * Read our lines with an AI voice and put each on the reference's mark, as
 * one soundtrack exactly `seconds` long.
 *
 * The reference's timing is kept, not the voice's: the shots are cut to the
 * reference, and its lines start where its shots do. A line may start up to
 * EARLY before its mark when the line before has ended (a slow voice gets
 * room instead of being rushed), and is sped up to at most MAX_TEMPO to end
 * before the next line's mark; past that it runs on and pushes the next line.
 * Tuned on the hockey clone (Brielle, 2026-10-21): 1.25× sounded rushed,
 * 1.15× with the early start fitted every line.
 */
const EARLY = 0.7;
const MAX_TEMPO = 1.15;
const GAP = 0.12;

/** The default voice per ad kind: a creator voice for social/UGC, a narrator for a VSL. */
export function defaultVoiceFor(kind: string): string {
  return kind === 'vsl' ? 'house-f1' : 'ugc-brielle';
}

type Take = { file: string; seconds: number; words: TimedWord[] };

/**
 * One line read, cut to its first and last spoken sound, with each word's
 * time inside the cut (for captions that follow the voice). Cached on voice +
 * words + neighbours.
 */
async function take(voiceId: string, text: string, prev: string | undefined, next: string | undefined): Promise<Take> {
  const voice = getVoice(voiceId);
  if (!voice) throw new Error(`Unknown voice "${voiceId}"`);
  if (voice.providerVoiceId.startsWith('TODO_')) throw new Error(`Voice "${voice.name}" has no provider id yet. Run: npm run voices:sync`);
  if (!keyChain('ELEVENLABS_API_KEY').length) throw new Error('ELEVENLABS_API_KEY is not set. Add it on the Accounts page.');
  const model = process.env.ELEVENLABS_MODEL ?? DEFAULT_MODEL;
  const cacheKey = `voice-line:v2|${voice.providerVoiceId}|${model}|${text}|${prev ?? ''}|${next ?? ''}`;
  const cached = await loadCached<{ seconds: number; words: TimedWord[] }>(cacheKey, 'wav');
  if (cached) return { file: localPath(cached.url)!, seconds: cached.meta.seconds, words: cached.meta.words ?? [] };

  // Each ElevenLabs key reads with its own copy of the voice (lib/voice/accountVoices.ts).
  const res = await voiceFetch(voice.providerVoiceId, (id) => `https://api.elevenlabs.io/v1/text-to-speech/${id}/with-timestamps?output_format=mp3_44100_128`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    // The neighbours keep the read's intonation continuous across separately read lines.
    body: JSON.stringify({ text, model_id: model, previous_text: prev, next_text: next }),
  });
  if (!res.ok) throw new Error(`ElevenLabs ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const body = (await res.json()) as {
    audio_base64?: string;
    alignment?: { characters: string[]; character_start_times_seconds: number[]; character_end_times_seconds: number[] };
  };
  if (!body.audio_base64) throw new Error('ElevenLabs returned no audio.');
  const spoken = body.alignment ? charactersToWords(body.alignment) : [];
  const dir = await mkdtemp(path.join(os.tmpdir(), 'voice-line-'));
  try {
    const raw = path.join(dir, 'raw.mp3');
    const out = path.join(dir, 'line.wav');
    await writeFile(raw, Buffer.from(body.audio_base64, 'base64'));
    // Cut to the speech the alignment reports, a breath either side: the
    // silence a read starts and ends with would push the line off its mark.
    const from = spoken.length ? Math.max(0, spoken[0].start - 0.04) : 0;
    const to = spoken.length ? spoken[spoken.length - 1].end + 0.08 : null;
    await ffmpeg([
      '-i',
      raw,
      '-af',
      `atrim=start=${from.toFixed(3)}${to ? `:end=${to.toFixed(3)}` : ''},asetpts=PTS-STARTPTS`,
      '-ar',
      '44100',
      '-ac',
      '2',
      out,
    ]);
    const seconds = await probeDuration(out);
    const words = spoken.map((w) => ({ word: w.word, start: +(w.start - from).toFixed(3), end: +(w.end - from).toFixed(3) }));
    const saved = await save({ data: await readFile(out), ext: 'wav', key: cacheKey, meta: { seconds, words } });
    return { file: localPath(saved.url)!, seconds, words };
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

/** Where each line goes and how fast: the reference's marks, an early start, a gentle speed-up. */
export function placeLines(lines: (VoiceLine & { seconds: number })[], total: number): { at: number; tempo: number }[] {
  let prevEnd = 0;
  return lines.map((l, i) => {
    if (!l.text.trim() || !(l.seconds > 0)) return { at: l.start, tempo: 1 };
    const nextMark = lines.slice(i + 1).find((n) => n.text.trim())?.start;
    const limit = (nextMark ?? total) - (nextMark != null ? 0.1 : 0.08);
    const at = Math.max(prevEnd + (i ? GAP : 0), l.start - EARLY, 0.05);
    const tempo = Math.min(MAX_TEMPO, Math.max(1, l.seconds / Math.max(0.3, limit - at)));
    prevEnd = at + l.seconds / tempo;
    return { at: +at.toFixed(3), tempo: +tempo.toFixed(3) };
  });
}

/**
 * The soundtrack: every line read and placed, mixed, loudness-normalised
 * (a TikTok-level read; the raw takes came out ~11 dB under the reference).
 * Lines whose words did not change come from the cache, so editing one line
 * re-reads only that line.
 */
export async function speakLines(args: {
  lines: VoiceLine[];
  voiceId: string;
  seconds: number;
  /** The reference's music to put under the voice (lib/voice/bed.ts); null/absent = the voice alone. */
  bed?: BedSource | null;
}): Promise<{ audioUrl: string; placed: PlacedLine[]; words: TimedWord[]; bed: BedMix | null }> {
  const spoken = args.lines.map((l, i) => ({ l, i })).filter(({ l }) => l.text.trim());
  if (!spoken.length) throw new Error('There are no lines to read.');
  const takes = new Map<number, Take>();
  for (const [k, { l, i }] of spoken.entries()) {
    takes.set(i, await take(args.voiceId, l.text.trim(), spoken[k - 1]?.l.text.trim(), spoken[k + 1]?.l.text.trim()));
  }
  const withSeconds = args.lines.map((l, i) => ({ ...l, seconds: takes.get(i)?.seconds ?? 0 }));
  const places = placeLines(withSeconds, args.seconds);

  const dir = await mkdtemp(path.join(os.tmpdir(), 'voice-mix-'));
  try {
    const inputs: string[] = [];
    const chains: string[] = [];
    let n = 0;
    for (const { i } of spoken) {
      const { at, tempo } = places[i];
      inputs.push('-i', takes.get(i)!.file);
      chains.push(
        `[${n}:a]${tempo > 1.001 ? `atempo=${tempo},` : ''}aresample=44100,aformat=channel_layouts=stereo,adelay=${Math.round(at * 1000)}:all=1[a${n}]`,
      );
      n++;
    }
    const total = args.seconds.toFixed(3);
    const mix =
      `${chains.join(';')};${Array.from({ length: n }, (_, k) => `[a${k}]`).join('')}` +
      `amix=inputs=${n}:normalize=0,apad=whole_dur=${total},atrim=0:${total},loudnorm=I=-15:TP=-1.5:LRA=11[out]`;
    const out = path.join(dir, 'voice.m4a');
    await ffmpeg([...inputs, '-filter_complex', mix, '-map', '[out]', '-ar', '44100', '-c:a', 'aac', '-b:a', '192k', out]);
    // The reference's music under it, where it has some. A failed split never loses the voice.
    let bed: BedMix | null = null;
    let final = out;
    if (args.bed) {
      const withBed = path.join(dir, 'voice-bed.m4a');
      bed = await mixBed(out, args.seconds, args.bed, withBed).catch(
        (err): BedMix => ({ mixed: false, levels: null, gainDb: null, note: `the reference's music could not be split: ${err instanceof Error ? err.message : err}` }),
      );
      if (bed.mixed) final = withBed;
      console.log(`[voice] bed: ${bed.note}${bed.gainDb != null ? ` (moved ${bed.gainDb} dB)` : ''}`);
    }
    const bedKey = bed?.mixed ? `|bed|${args.bed!.file}|${JSON.stringify(args.bed!.spans)}|${bed.gainDb}` : '';
    const saved = await save({
      data: await readFile(final),
      ext: 'm4a',
      key: `voice-track|${args.voiceId}|${total}|${JSON.stringify(args.lines.map((l) => [l.start, l.text]))}${bedKey}`,
    });
    // Each word where it is heard in the soundtrack: the captions' timing.
    const words = spoken.flatMap(({ i }) => {
      const { at, tempo } = places[i];
      return takes.get(i)!.words.map((w) => ({ word: w.word, start: +(at + w.start / tempo).toFixed(3), end: +(at + w.end / tempo).toFixed(3) }));
    });
    return {
      words,
      bed,
      audioUrl: saved.url,
      placed: args.lines.map((l, i) => ({ ...l, at: places[i].at, tempo: places[i].tempo, seconds: +(takes.get(i)?.seconds ?? 0).toFixed(3) })),
    };
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}
