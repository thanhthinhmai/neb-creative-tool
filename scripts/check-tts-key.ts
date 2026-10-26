/**
 * Is the ElevenLabs key working? Run: npm run check:tts
 *
 * ElevenLabs keys are SCOPED. A key can be perfectly valid and still be
 * rejected because it lacks a permission, and the HTTP status for that is 401
 * — the same status as a bad key. So this probes each capability the pipeline
 * needs INDEPENDENTLY and never stops at the first failure: one run should tell
 * you every permission to switch on, not just the first one.
 *
 *   voices_read   list your voices, browse the public library
 *   voices_write  copy a library voice into your account
 *   text_to_speech  synthesise, with per-character alignment
 *
 * The synthesis probe spends a few characters of quota. The rest are free.
 */
import { listVoices, searchLibrary, ElevenLabsTTSProvider } from '../lib/providers/elevenlabs';

interface Probe {
  label: string;
  need: string;
  ok: boolean;
  detail: string;
}

const probes: Probe[] = [];
const missingPermissions = new Set<string>();

/** ElevenLabs states the permission by name; take it verbatim rather than guess. */
function classify(err: unknown): { detail: string; permission?: string; invalidKey?: boolean } {
  const msg = err instanceof Error ? err.message : String(err);
  const perm = msg.match(/permission\s+([a-z_]+)/i)?.[1];
  if (perm) return { detail: `missing permission "${perm}"`, permission: perm };
  if (/invalid[_ ]api[_ ]key|401/i.test(msg) && /invalid/i.test(msg)) {
    return { detail: 'the key itself was rejected', invalidKey: true };
  }
  return { detail: msg.slice(0, 220) };
}

async function probe<T>(label: string, need: string, fn: () => Promise<T>): Promise<T | null> {
  try {
    const value = await fn();
    probes.push({ label, need, ok: true, detail: '' });
    return value;
  } catch (err) {
    const { detail, permission } = classify(err);
    if (permission) missingPermissions.add(permission);
    probes.push({ label, need, ok: false, detail });
    return null;
  }
}

async function main() {
  const key = process.env.ELEVENLABS_API_KEY;
  console.log(`\nkey    : ${key ? `${key.slice(0, 6)}…${key.slice(-4)} · ${key.length} chars` : 'NOT SET'}`);
  console.log(`model  : ${process.env.ELEVENLABS_MODEL ?? 'eleven_multilingual_v2'}\n`);

  if (!key) {
    console.log('Add to .env.local:\n');
    console.log('  TTS_PROVIDER=elevenlabs');
    console.log('  ELEVENLABS_API_KEY=<your key>\n');
    console.log('Get one at https://elevenlabs.io/app/settings/api-keys\n');
    process.exitCode = 1;
    return;
  }

  // ── 1. Your own voices ───────────────────────────────────────────────────
  const own = await probe('list your voices', 'voices_read', () => listVoices());
  if (own) {
    console.log(`PASS  list your voices — ${own.length} in this account`);
    for (const v of own.slice(0, 8)) {
      console.log(
        `        ${v.name.slice(0, 28).padEnd(30)} ${(v.labels?.gender ?? '?').padEnd(8)} ${v.voice_id}`,
      );
    }
    if (own.length > 8) console.log(`        … and ${own.length - 8} more`);
  }

  // ── 2. The public Voice Library ──────────────────────────────────────────
  const lib = await probe('browse the voice library', 'voices_read', () =>
    searchLibrary({
      gender: 'male',
      accent: 'american',
      search: 'deep authoritative professional',
      pageSize: 5,
    }),
  );
  if (lib) {
    console.log(`\nPASS  browse the voice library — ${lib.length} match(es) for a sample search`);
    for (const v of lib.slice(0, 5)) {
      const detail = [v.gender, v.accent, v.age, v.use_case].filter(Boolean).join(' · ');
      console.log(`        ${v.name.slice(0, 28).padEnd(30)} ${detail}`);
    }
  }

  // ── 3. Synthesis with per-character alignment ────────────────────────────
  // Uses a voice from the account when there is one, otherwise still probes so
  // a permission problem surfaces even on an empty account.
  const voiceId = own?.[0]?.voice_id;
  if (!voiceId) {
    // No voice to test with — but the PERMISSION is still worth probing, and a
    // deliberately bogus voice id separates the two failure modes cleanly:
    // a permission error means text_to_speech is off; "voice not found" means
    // the permission is fine and only the voice was missing.
    await probe('synthesise with timestamps', 'text_to_speech', async () => {
      try {
        await new ElevenLabsTTSProvider().synthesize({
          text: 'probe',
          voiceId: 'probe_voice_id_that_does_not_exist',
          speed: 1.0,
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (/permission/i.test(msg)) throw err; // a real permission failure
        // Anything else (404, voice_not_found) means the permission is present.
        return 'permission present — no voice to test against yet';
      }
      return 'ok';
    });
    console.log('\nNOTE  synthesis probed with a bogus voice id — no voice in the account yet,');
    console.log('      so this checks the permission only, not a real read.');
  } else {
    const result = await probe('synthesise with timestamps', 'text_to_speech', () =>
      new ElevenLabsTTSProvider().synthesize({
        text: 'It is not coffee. She quit two years ago.',
        voiceId,
        speed: 1.1,
      }),
    );
    if (result) {
      console.log(`\nPASS  synthesise with timestamps`);
      console.log(`        voice     ${own?.[0]?.name}`);
      console.log(`        audio     ${result.audioUrl}`);
      console.log(`        duration  ${result.durationS}s · ${result.words.length} words`);
      for (const w of result.words.slice(0, 5)) {
        console.log(`          ${w.start.toFixed(2).padStart(5)}s – ${w.end.toFixed(2).padStart(5)}s  ${w.word}`);
      }
      const ends = result.words.filter((w) => /[.!?]$/.test(w.word));
      const ok = ends.length > 0;
      console.log(
        `        sentence ends detected: ${ends.length}${ok ? ` (${ends.map((w) => w.word).join(' ')})` : ' — SEGMENTER WILL BREAK'}`,
      );
      if (!ok) probes.push({ label: 'punctuation survives alignment', need: '-', ok: false, detail: 'no sentence ends found' });
    }
  }

  // ── Summary ──────────────────────────────────────────────────────────────
  const failed = probes.filter((p) => !p.ok);
  console.log('\n────────────────────────────────────────────────────────────');
  for (const p of probes) {
    console.log(`  ${p.ok ? 'PASS' : 'FAIL'}  ${p.label.padEnd(30)} ${p.ok ? '' : p.detail}`);
  }

  if (missingPermissions.size > 0) {
    console.log('\n  The key is valid — it is missing permissions, which returns the same');
    console.log('  401 a bad key does. Enable these on the key, then re-run:\n');
    for (const p of missingPermissions) console.log(`      ${p}`);
    console.log('\n  https://elevenlabs.io/app/settings/api-keys  ->  edit the key');
    console.log('  Simplest: give it full access while developing, then narrow it.');
  }

  console.log(
    failed.length === 0
      ? '\n  Key works. Next: npm run voices:sync -- --library --apply\n'
      : `\n  ${failed.length} check(s) failed.\n`,
  );
  process.exitCode = failed.length === 0 ? 0 : 1;
}

main().catch((err) => {
  console.error(`\n${err instanceof Error ? err.message : err}\n`);
  process.exitCode = 1;
});
