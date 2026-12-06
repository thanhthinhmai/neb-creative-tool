/**
 * Try the voice/music split on reference videos: levels, time, and how much voice
 * is left in the bed (the bed split again: its voice part against the original voice).
 *   npx tsx --env-file=.env.local scripts/try-separate.ts [file|projectId ...]
 * With no arguments: the 8 newest UGC/VSL projects' references (and 3 Social ones).
 */
import { desc, eq } from 'drizzle-orm';
import { db } from '../lib/db';
import { socialProjects } from '../lib/db/schema';
import { localPath } from '../lib/storage';
import { decodeStereo, referenceBed, separateSamples, speakingLevel } from '../lib/render/separate';

async function files(): Promise<{ label: string; file: string }[]> {
  const args = process.argv.slice(2);
  if (args.length) {
    const out: { label: string; file: string }[] = [];
    for (const a of args) {
      if (/[\/.]/.test(a)) out.push({ label: a, file: a });
      else {
        const [p] = await db.select().from(socialProjects).where(eq(socialProjects.id, a));
        const f = p?.referenceVideoUrl ? localPath(p.referenceVideoUrl) : null;
        if (f) out.push({ label: `${p.adKind} ${p.name}`, file: f });
      }
    }
    return out;
  }
  const rows = await db.select({ id: socialProjects.id, name: socialProjects.name, kind: socialProjects.adKind, url: socialProjects.referenceVideoUrl })
    .from(socialProjects).orderBy(desc(socialProjects.createdAt)).limit(400);
  const seen = new Set<string>();
  const pick = (kinds: string[], n: number) => rows.filter((r) => kinds.includes(r.kind ?? '') && r.url && !seen.has(r.url) && seen.add(r.url)).slice(0, n);
  return [...pick(['ugc', 'vsl'], 8), ...pick(['social'], 3)].flatMap((r) => {
    const f = r.url ? localPath(r.url) : null;
    return f ? [{ label: `${r.kind} ${r.name} (${r.id.slice(0, 8)})`, file: f }] : [];
  });
}

async function main() {
for (const { label, file } of await files()) {
  try {
    const t0 = Date.now();
    const bed = await referenceBed(file, () => {});
    const took = (Date.now() - t0) / 1000;
    const orig = speakingLevel(await decodeStereo(localPath(bed.voiceUrl)!));
    const again = await separateSamples(await decodeStereo(localPath(bed.bedUrl)!));
    const left = speakingLevel(again.vocals);
    console.log(`${label}\n  ${took.toFixed(1)} s · ${JSON.stringify(bed.levels)}\n  voice ${orig?.toFixed(1)} dB · voice left in bed ${left?.toFixed(1)} dB (${orig != null && left != null ? (left - orig).toFixed(1) : '-'} dB)\n  bed ${bed.bedUrl}  voice ${bed.voiceUrl}`);
  } catch (err) {
    console.log(`${label}: FAILED ${err instanceof Error ? err.message : err}`);
  }
}
}
main().then(() => process.exit(0));
