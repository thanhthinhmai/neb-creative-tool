/**
 * Known-answer bench for the voice/music split (lib/render/separate.ts): an AI
 * voice from a run and a music track the app has, mixed at a known level, split
 * again. Prints how close the bed is to the music (SDR, dB: higher is better),
 * how much voice is left in it, and whether the measured music level and
 * "has a bed" come out right. Voice alone must give hasBed=false.
 *   npx tsx --env-file=.env.local scripts/bench-separate.ts
 */
import { desc, isNotNull } from 'drizzle-orm';
import { db } from '../lib/db';
import { projects, runs, socialProjects } from '../lib/db/schema';
import { localPath } from '../lib/storage';
import { bedLevels, decodeStereo, separateSamples } from '../lib/render/separate';

const db10 = (x: number) => 10 * Math.log10(x + 1e-20);
function power(a: Float32Array, from = 0, to = a.length): number {
  let s = 0;
  for (let i = from; i < to; i++) s += a[i] * a[i];
  return s / Math.max(1, to - from);
}

async function main() {
  const voices = (await db.select({ u: runs.audioUrl }).from(runs).where(isNotNull(runs.voiceLines)).orderBy(desc(runs.createdAt)).limit(40))
    .map((r) => r.u).filter((u, i, a): u is string => Boolean(u) && a.indexOf(u) === i).slice(0, 3);
  const musics = [
    ...(await db.select({ u: socialProjects.musicUrl }).from(socialProjects).where(isNotNull(socialProjects.musicUrl)).limit(20)),
    ...(await db.select({ u: projects.musicUrl }).from(projects).where(isNotNull(projects.musicUrl)).limit(20)),
  ].map((r) => r.u).filter((u, i, a): u is string => Boolean(u) && a.indexOf(u) === i).slice(0, 4);
  for (const vu of voices) {
    const voice = await decodeStereo(localPath(vu)!);
    const alone = bedLevels(await separateSamples(voice));
    console.log(`voice ${vu} alone → hasBed=${alone.hasBed} ${JSON.stringify(alone)}`);
    for (const mu of musics) {
      const musicRaw = await decodeStereo(localPath(mu)!);
      const n = voice.length;
      const music = new Float32Array(n);
      for (let i = 0; i < n; i++) music[i] = musicRaw[i % musicRaw.length];
      for (const rel of [-8, -14, -20]) {
        // Music set `rel` dB under the voice (power over the whole length while the voice is on).
        const g = Math.sqrt(power(voice) / power(music) * 10 ** (rel / 10));
        const m = music.map((x) => x * g);
        const mix = new Float32Array(n);
        for (let i = 0; i < n; i++) mix[i] = voice[i] + m[i];
        const t0 = Date.now();
        const st = await separateSamples(mix);
        const L = bedLevels(st);
        const err = new Float32Array(n);
        const verr = new Float32Array(n);
        for (let i = 0; i < n; i++) {
          err[i] = st.accompaniment[i] - m[i];
          verr[i] = st.vocals[i] - voice[i];
        }
        console.log(`  + ${mu.slice(-28)} at ${rel} dB: bed SDR ${(db10(power(m)) - db10(power(err))).toFixed(1)} dB · voice SDR ${(db10(power(voice)) - db10(power(verr))).toFixed(1)} dB · measured bedVsVoice ${L.bedVsVoiceDb} · hasBed=${L.hasBed} · ${((Date.now() - t0) / 1000).toFixed(1)} s for ${(n / 2 / 44100).toFixed(0)} s`);
      }
    }
  }
}
main().then(() => process.exit(0));
