/**
 * The spoken lines of a video, timed: what a reference says (from its
 * transcript) and what our version says in the same places.
 *
 * Shared by every "from a reference video" ad (Social, UGC, VSL): the
 * reference sets where each line starts and how long it may be; our line is
 * the reference's rewritten for our product, read by an AI voice and placed
 * on the same marks (lib/voice/speak.ts).
 */

export type TimedWord = { word: string; start: number; end: number };

export interface VoiceLine {
  /** Where the reference says it, in seconds. */
  start: number;
  end: number;
  /** The reference's words. */
  ref: string;
  /** Ours, read by the voice. Empty = silent there. */
  text: string;
}

/** A line as read: where it was put and how fast, for the panel and a re-read of one line. */
export interface PlacedLine extends VoiceLine {
  at: number;
  seconds: number;
  tempo: number;
}

/** A transcript worth rewriting: a few words of music lyrics or a "wow" is not a voiceover. */
export function hasSpeech(words: TimedWord[] | null | undefined): boolean {
  return (words?.length ?? 0) >= 8;
}

/**
 * The reference's words are a song's lyrics, not a voiceover ("[singing] Yeah,
 * yeah…"): its music is the sound to keep. Rewriting the lyrics and reading them
 * with a voice dropped the song (Longhorns clone, 2026-11-17).
 */
export function isSong(text: string | null | undefined): boolean {
  return /^\s*[[(]\s*(singing|sings|music|song|lyrics)\b/i.test(text ?? '') || /[♪♫]/.test(text ?? '');
}

const SENTENCE_END = /[.!?…]["')\]]?$/;
const CLAUSE_END = /[,;:—–-]$/;

/**
 * Split a transcript into lines: at the end of each sentence, and at a pause
 * of 0.6s or more. A sentence over 6s is split again at its commas, so a long
 * line can be rewritten and placed in parts.
 */
export function linesFromWords(words: TimedWord[]): VoiceLine[] {
  const out: TimedWord[][] = [];
  let cur: TimedWord[] = [];
  for (const [i, w] of words.entries()) {
    const next = words[i + 1];
    cur.push(w);
    const pause = next ? next.start - w.end : Infinity;
    if (SENTENCE_END.test(w.word) || pause >= 0.6 || !next) {
      out.push(cur);
      cur = [];
    }
  }
  const split = out.flatMap((line) => {
    if (line[line.length - 1].end - line[0].start <= 6) return [line];
    const parts: TimedWord[][] = [];
    let part: TimedWord[] = [];
    for (const w of line) {
      part.push(w);
      if (CLAUSE_END.test(w.word) && part[part.length - 1].end - part[0].start >= 1.5) {
        parts.push(part);
        part = [];
      }
    }
    if (part.length) parts.push(part);
    return parts;
  });
  return split.map((l) => {
    const ref = l.map((w) => w.word).join(' ');
    return { start: +l[0].start.toFixed(2), end: +l[l.length - 1].end.toFixed(2), ref, text: '' };
  });
}

export const wordCount = (s: string) => s.trim().split(/\s+/).filter(Boolean).length;
