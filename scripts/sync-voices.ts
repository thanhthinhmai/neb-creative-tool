/**
 * Fill in real ElevenLabs voice ids.
 *
 *   npm run voices:sync                      map from voices already in your account
 *   npm run voices:sync -- --library         search the public Voice Library (dry run)
 *   npm run voices:sync -- --library --apply copy those voices in, then map
 *
 * Why two modes: `GET /v2/voices` returns only what is already in YOUR account,
 * which on a fresh account is a handful of defaults. The voices a product like
 * this actually ships — "Male · American · Deep, professional" — live in the
 * public Voice Library. You search it, copy the ones you want into your account,
 * and the copy gets an id you can synthesise with. The library id will not work.
 *
 * The catalogue in lib/domain/voices.ts is a product decision (which voices we
 * offer, how we describe them). The ids are an account fact, different for every
 * account, so they are never hardcoded — they are written to
 * lib/domain/voices.generated.json.
 */
import fs from 'node:fs';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  listVoices,
  searchLibrary,
  addLibraryVoice,
  type LibraryVoice,
} from '../lib/providers/elevenlabs';
import { VOICES } from '../lib/domain/voices';
import { pickBest, type Candidate } from '../lib/domain/voiceMatch';

const OUT = path.join(process.cwd(), 'lib', 'domain', 'voices.generated.json');

interface SyncedVoice {
  id: string;
  name?: string;
  previewUrl?: string;
  wps?: number;
}

/** Existing entries so a re-sync does not throw away measured wps values. */
function existingMap(): Record<string, SyncedVoice> {
  try {
    return JSON.parse(fs.readFileSync(OUT, 'utf8'));
  } catch {
    return {};
  }
}
const USE_LIBRARY = process.argv.includes('--library');
const APPLY = process.argv.includes('--apply');

/** Map from what is already in the account, scored rather than gender-matched. */
async function fromAccount(): Promise<Record<string, SyncedVoice>> {
  const remote = await listVoices();
  console.log(`  ${remote.length} voices already in this account\n`);
  if (remote.length === 0) {
    console.log('  Your account has no voices. Run with --library to pull some in.\n');
    return {};
  }

  const candidates: Candidate[] = remote.map((v) => ({
    id: v.voice_id,
    name: v.name,
    gender: v.labels?.gender,
    accent: v.labels?.accent,
    age: v.labels?.age,
    useCase: v.labels?.use_case,
    descriptive: v.labels?.descriptive,
    description: v.description,
  }));

  const prior = existingMap();
  const mapping: Record<string, SyncedVoice> = {};
  const taken = new Set<string>();

  for (const slot of VOICES) {
    const best = pickBest(
      { gender: slot.gender, accent: slot.accent, search: slot.library?.search, preferAge: slot.library?.preferAge },
      candidates,
      taken,
    );
    if (!best) {
      console.log(`  ${'(no good match)'.padEnd(34)} ${slot.id.padEnd(20)} — nothing scored high enough`);
      continue;
    }
    taken.add(best.candidate.id);
    const preview = remote.find((r) => r.voice_id === best.candidate.id)?.preview_url;
    mapping[slot.id] = {
      id: best.candidate.id,
      name: best.candidate.name,
      previewUrl: preview,
      // Keep a previously measured rate if the slot still points at the same voice.
      wps: prior[slot.id]?.id === best.candidate.id ? prior[slot.id]?.wps : undefined,
    };
    console.log(
      `  ${best.candidate.name.slice(0, 32).padEnd(34)} -> ${slot.id.padEnd(20)} ` +
        `${String(best.score).padStart(3)}  ${best.reasons.join(', ')}`,
    );
  }
  return mapping;
}

/** Search the public library for each slot, optionally copying matches in. */
async function fromLibrary(): Promise<Record<string, SyncedVoice>> {
  console.log(
    APPLY
      ? '  Copying matches into your ElevenLabs account.\n'
      : '  DRY RUN — showing what would be copied in. Add --apply to do it.\n',
  );

  const existing = await listVoices();
  const alreadyNamed = new Map(existing.map((v) => [v.name, v.voice_id]));

  const prior = existingMap();
  const mapping: Record<string, SyncedVoice> = {};
  const taken = new Set<string>();

  for (const slot of VOICES) {
    const label = `${slot.name}`;

    // Idempotent: if a previous run already copied this slot in, reuse it
    // rather than filling the account with duplicates.
    const already = alreadyNamed.get(label);
    if (already) {
      mapping[slot.id] = { id: already, name: label, wps: prior[slot.id]?.wps };
      console.log(`  ${'(already added)'.padEnd(30)} ${slot.id.padEnd(20)} ${already}`);
      continue;
    }

    let results: LibraryVoice[] = [];
    try {
      results = await searchLibrary({
        gender: slot.gender,
        accent: slot.accent.toLowerCase(),
        search: slot.library?.search,
        sort: 'cloned_by_count',
        pageSize: 20,
      });
    } catch (err) {
      console.log(`  search failed for ${slot.id}: ${err instanceof Error ? err.message : err}`);
      continue;
    }

    const pick = results.find((v) => !taken.has(v.voice_id));
    if (!pick) {
      console.log(`  ${'(no match)'.padEnd(30)} ${slot.id.padEnd(20)} "${slot.library?.search ?? ''}"`);
      continue;
    }
    taken.add(pick.voice_id);

    const detail = [pick.gender, pick.accent, pick.age, pick.use_case].filter(Boolean).join(' · ');
    console.log(`  ${pick.name.slice(0, 28).padEnd(30)} -> ${slot.id.padEnd(20)} ${detail}`);

    if (!APPLY) continue;
    try {
      // Named after OUR slot, so a re-run recognises it and the ElevenLabs UI
      // shows which product slot each copied voice belongs to.
      const newId = await addLibraryVoice({
        publicOwnerId: pick.public_owner_id,
        voiceId: pick.voice_id,
        newName: label,
      });
      mapping[slot.id] = { id: newId, name: pick.name, previewUrl: pick.preview_url };
    } catch (err) {
      console.log(`      copy failed: ${err instanceof Error ? err.message : err}`);
    }
  }
  return mapping;
}

async function main() {
  if (!process.env.ELEVENLABS_API_KEY) {
    console.error(
      '\nELEVENLABS_API_KEY is not set. Get one at elevenlabs.io/app/settings/api-keys\n' +
        'and put it in .env.local.\n',
    );
    process.exitCode = 1;
    return;
  }

  console.log(`\n${USE_LIBRARY ? 'Searching the public Voice Library' : 'Reading voices in your account'}…\n`);
  const mapping = USE_LIBRARY ? await fromLibrary() : await fromAccount();

  if (USE_LIBRARY && !APPLY) {
    console.log('\nNothing written — this was a dry run.');
    console.log('Re-run with:  npm run voices:sync -- --library --apply\n');
    return;
  }

  await writeFile(OUT, `${JSON.stringify(mapping, null, 2)}\n`);
  const wired = Object.keys(mapping).length;
  console.log(`\nwrote ${wired}/${VOICES.length} mappings to lib/domain/voices.generated.json`);
  if (wired < VOICES.length) {
    console.log(`${VOICES.length - wired} slot(s) still unmapped — those voices fail loudly rather`);
    console.log('than substituting a different one. Edit the JSON to pin them by hand.');
  }
  console.log('\nNote: the house voices ("House - Male 1" …) are placeholders here. A branded');
  console.log('voice nobody else can use requires voice cloning in your own ElevenLabs');
  console.log('account — the library is shared, so library voices are not exclusive to you.\n');
}

main().catch((err) => {
  console.error(`\n${err instanceof Error ? err.message : err}\n`);
  process.exitCode = 1;
});
