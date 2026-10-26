import path from 'node:path';
import { readJson, writeJson } from '../accounts/jsonFile';
import { profileDir } from '../browser/chrome';
import { allKeys, keyAccountId, keyedFetch, SkipKey } from '../keys';
import { fetchFor } from '../proxy/proxy';

/**
 * ElevenLabs voices across several keys (several ElevenLabs accounts).
 *
 * A voice copied in from the public Voice Library gets a new id in the account
 * that copied it, and that id exists nowhere else: when a job moved to another
 * key, the read failed with "voice not found". So each key keeps its own copy:
 *   - a premade voice, or a library id that synthesises as it is, is used as is
 *     on any key;
 *   - a library voice the key does not have is copied into that key's account
 *     the first time it is needed (free), and the copy's id is remembered;
 *   - a voice made inside one account (cloned, designed) cannot be copied:
 *     only the key(s) whose account has it are used for it.
 * Which voice a line was read with stays the catalogue's id (cache keys and
 * saved lines do not change); only the id sent to ElevenLabs differs per key.
 *
 * Kept in elevenlabs-voices.json next to the other stores. Keys never appear:
 * accounts are named by their fingerprint id (key:<sha16>).
 */

type Origin =
  /** Copyable from the Voice Library. */
  | { kind: 'library'; publicOwnerId: string; originalVoiceId: string }
  /** ElevenLabs' own voices: every account has them. */
  | { kind: 'premade' }
  /** Made in an account (clone, design): only these accounts can read with it. */
  | { kind: 'own'; owners: string[] };

interface Store {
  /** voice id (as the catalogue has it) → where it comes from. */
  origins: Record<string, Origin>;
  /** key account id → voice id → that account's own copy. */
  copies: Record<string, Record<string, string>>;
}

const API = 'https://api.elevenlabs.io/v1';
const file = () => path.join(path.dirname(profileDir('flow')), 'elevenlabs-voices.json');
const read = (): Store => {
  const s = readJson<Partial<Store>>(file(), () => ({}));
  return { origins: s.origins ?? {}, copies: s.copies ?? {} };
};
const write = (change: (s: Store) => void) => {
  const s = read();
  change(s);
  writeJson(file(), s);
};

/** The id to send for this voice on this key: its own copy when it has one. */
function idOn(key: string, voiceId: string): string {
  return read().copies[keyAccountId(key)]?.[voiceId] ?? voiceId;
}

/** Did ElevenLabs answer that the voice is not in this account? (The body is read from a clone.) */
async function voiceMissing(res: Response): Promise<boolean> {
  if (res.ok) return false;
  if (res.status !== 404 && res.status !== 400 && res.status !== 422) return false;
  const body = await res
    .clone()
    .text()
    .catch(() => '');
  return (
    res.status === 404 || /voice_not_found|voice[_ ]id.*(not|does not) (found|exist)|voice.*does not exist|invalid_voice_id|voice_does_not_exist/i.test(body)
  );
}

/**
 * Where a voice comes from, asked once of the accounts (GET /v1/voices/{id},
 * read only) and remembered. null when no account knows it.
 */
async function originOf(voiceId: string): Promise<Origin | null> {
  const known = read().origins[voiceId];
  if (known) return known;
  for (const key of allKeys('ELEVENLABS_API_KEY')) {
    const f = await fetchFor(keyAccountId(key)).catch(() => fetch);
    const res = await f(`${API}/voices/${voiceId}`, { headers: { 'xi-api-key': key }, signal: AbortSignal.timeout(15_000) }).catch(() => null);
    if (!res?.ok) continue;
    const v = (await res.json().catch(() => null)) as { category?: string; sharing?: { public_owner_id?: string; original_voice_id?: string } | null } | null;
    if (!v) continue;
    let origin: Origin;
    if (v.category === 'premade') origin = { kind: 'premade' };
    else if (v.sharing?.public_owner_id)
      origin = { kind: 'library', publicOwnerId: v.sharing.public_owner_id, originalVoiceId: v.sharing.original_voice_id || voiceId };
    else origin = { kind: 'own', owners: [keyAccountId(key)] };
    write((s) => void (s.origins[voiceId] = origin));
    return origin;
  }
  return null;
}

/** Copy a library voice into this key's account (free), remember the copy's id. */
async function copyInto(key: string, f: typeof fetch, voiceId: string): Promise<string> {
  const origin = await originOf(voiceId);
  if (!origin) throw new SkipKey(`ElevenLabs: this account cannot use voice ${voiceId}, and no account says where it comes from.`);
  if (origin.kind === 'own') {
    throw new SkipKey(`ElevenLabs: voice ${voiceId} was made in another ElevenLabs account and cannot be copied into this one.`);
  }
  if (origin.kind === 'premade') throw new SkipKey(`ElevenLabs: this account cannot use the built-in voice ${voiceId}.`);
  const res = await f(`${API}/voices/add/${origin.publicOwnerId}/${origin.originalVoiceId}`, {
    method: 'POST',
    headers: { 'xi-api-key': key, 'content-type': 'application/json' },
    body: JSON.stringify({ new_name: `ct-${voiceId}` }),
    signal: AbortSignal.timeout(30_000),
  });
  const j = (await res.json().catch(() => ({}))) as { voice_id?: string; detail?: unknown };
  if (!res.ok || !j.voice_id) {
    // Voice slots full, no permission, plan without the library: this key cannot read with it.
    throw new SkipKey(
      `ElevenLabs: could not add voice ${voiceId} to this account (${res.status}${j.detail ? ` ${JSON.stringify(j.detail).slice(0, 120)}` : ''}).`,
    );
  }
  const copy = j.voice_id;
  write((s) => void ((s.copies[keyAccountId(key)] ??= {})[voiceId] = copy));
  console.warn(`[elevenlabs] voice ${voiceId} copied into another ElevenLabs account for this job`);
  return copy;
}

/** Keys allowed for a voice: only its owners for a voice made in one account. */
function onlyFor(voiceId: string): ((key: string) => boolean) | undefined {
  const o = read().origins[voiceId];
  if (o?.kind !== 'own') return undefined;
  return (key) => o.owners.includes(keyAccountId(key));
}

/**
 * A request that speaks with a voice, over the ElevenLabs keys: each key uses
 * its own copy of the voice, copies it in when it has none and can, and is
 * skipped (not marked) when it cannot. `url(id)` builds the URL for the id to
 * send. The usual key rules still apply (refused / out of quota → next key).
 */
export async function voiceFetch(voiceId: string, url: (id: string) => string, init: RequestInit): Promise<Response> {
  const only = onlyFor(voiceId);
  const { res } = await keyedFetch(
    'ELEVENLABS_API_KEY',
    async (key, f) => {
      const send = (id: string) => f(url(id), { ...init, headers: { ...(init.headers as Record<string, string>), 'xi-api-key': key } });
      const first = idOn(key, voiceId);
      const res = await send(first);
      if (!(await voiceMissing(res))) return res;
      await res.text().catch(() => '');
      // A copy deleted in the account: forget it, then copy again.
      if (first !== voiceId) write((s) => void delete s.copies[keyAccountId(key)]?.[voiceId]);
      return send(await copyInto(key, f, voiceId));
    },
    only ? { only } : undefined,
  );
  return res;
}
