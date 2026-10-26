/**
 * A music bed under a video's own sound: looped or cut to the video's length,
 * at a chosen level, faded in and out, and pushed down ("ducked") while the
 * voice speaks so the words stay clear. Used by the export (render.ts).
 */

/** The bed's level when nobody chose one: background, under a voice. */
export const DEFAULT_MUSIC_VOLUME = 0.2;

export function clampVolume(v: unknown): number {
  const n = typeof v === 'number' && Number.isFinite(v) ? v : DEFAULT_MUSIC_VOLUME;
  return Math.min(1, Math.max(0, n));
}

/**
 * The filter graph lines that mix the bed under the main sound.
 *   main   the label of the main sound after any speed change (e.g. "[main]")
 *   music  the input label of the music, given with -stream_loop -1 (e.g. "[7:a]")
 *   seconds  the finished video's length
 * Ends in `[out]`.
 */
export function musicBedGraph(args: { main: string; music: string; seconds: number; volume: number; out?: string }): string[] {
  const T = Math.max(0.5, args.seconds);
  const fadeOutAt = Math.max(0, T - 1.5).toFixed(3);
  const out = args.out ?? '[aout]';
  return [
    `${args.main}asplit=2[mainmix][sidechain]`,
    // Brought to one loudness first (-14 LUFS, the level ad platforms play at), so the level means the same for
    // every track: a quietly mastered song no longer vanishes under the voice, a loud one no longer drowns it.
    `${args.music}atrim=0:${T.toFixed(3)},asetpts=PTS-STARTPTS,aresample=44100,aformat=channel_layouts=stereo,` +
      `loudnorm=I=-14:TP=-1.5:LRA=11,aresample=44100,` +
      `volume=${clampVolume(args.volume).toFixed(3)},afade=t=in:d=0.5,afade=t=out:st=${fadeOutAt}:d=1.5[bed]`,
    // Ducked by about 6 dB while the voice is above the threshold (still heard under the words), back within a third of a second.
    `[bed][sidechain]sidechaincompress=threshold=0.04:ratio=4:attack=15:release=350[ducked]`,
    `[mainmix][ducked]amix=inputs=2:duration=first:normalize=0${out}`,
  ];
}
