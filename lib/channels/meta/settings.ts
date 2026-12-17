import path from 'node:path';
import { readJson, writeJson } from '../../accounts/jsonFile';
import { profileDir } from '../../browser/chrome';

/**
 * The Meta app (developers.facebook.com) our Instagram and Facebook channels
 * connect through: its App ID and App Secret, typed by the owner in
 * Settings › Meta app. Kept sealed by the vault (meta-settings.json, see
 * SECRET_FILE in lib/accounts/vault.ts); the secret never goes back to a page.
 */

export const GRAPH = 'https://graph.facebook.com/v23.0';
const TIMEOUT_MS = 10_000;

export interface MetaSettings {
  appId: string;
  appSecret: string;
  savedAt: number;
  /** The last "Check": the app's name on Meta when the pair worked, else the reason. */
  check: { at: number; ok: boolean; appName?: string; error?: string } | null;
}

const file = () => path.join(path.dirname(profileDir('flow')), 'meta-settings.json');

export function readMeta(): MetaSettings | null {
  const s = readJson<Partial<MetaSettings>>(file(), () => ({}));
  if (!s.appId || !s.appSecret) return null;
  return { appId: s.appId, appSecret: s.appSecret, savedAt: s.savedAt ?? 0, check: s.check ?? null };
}

function write(s: MetaSettings | null) {
  writeJson(file(), s ?? {}, 0o600);
}

const mask = (s: string) => `•••${s.slice(-4)}`;

/** For the page: the App ID, the secret's last 4 characters, the last check. */
export function publicMeta() {
  const s = readMeta();
  return { app: s ? { appId: s.appId, secret: mask(s.appSecret), savedAt: s.savedAt, check: s.check } : null };
}

/** Ask Meta whether this App ID and App Secret go together; on success, the app's name. */
export async function checkPair(appId: string, appSecret: string): Promise<NonNullable<MetaSettings['check']>> {
  const at = Date.now();
  try {
    const q = new URLSearchParams({ client_id: appId, client_secret: appSecret, grant_type: 'client_credentials' });
    const r = await fetch(`${GRAPH}/oauth/access_token?${q}`, { signal: AbortSignal.timeout(TIMEOUT_MS) });
    const j = (await r.json().catch(() => ({}))) as { access_token?: string; error?: { message?: string } };
    if (!r.ok || !j.access_token) {
      const msg = j.error?.message ?? `Meta answered ${r.status}`;
      return { at, ok: false, error: /client secret|client_id|application id|app id/i.test(msg) ? 'Meta refused this App ID and App Secret: check both on developers.facebook.com › your app › App settings › Basic.' : msg };
    }
    const a = await fetch(`${GRAPH}/${appId}?${new URLSearchParams({ fields: 'name', access_token: j.access_token })}`, { signal: AbortSignal.timeout(TIMEOUT_MS) });
    const aj = (await a.json().catch(() => ({}))) as { name?: string };
    return { at, ok: true, appName: aj.name ?? undefined };
  } catch (err) {
    const timeout = err instanceof Error && /timeout|abort/i.test(err.name + err.message);
    return { at, ok: false, error: timeout ? 'Meta did not answer in 10 s: check the internet connection.' : `Could not reach Meta (${err instanceof Error ? err.message : String(err)}).` };
  }
}

/**
 * Save the pair and check it with Meta. An empty secret keeps the saved one,
 * so the App ID can be corrected without typing the secret again.
 */
export async function saveMeta(input: { appId?: string; appSecret?: string }) {
  const saved = readMeta();
  const appId = (input.appId ?? '').trim() || saved?.appId || '';
  const appSecret = (input.appSecret ?? '').trim() || saved?.appSecret || '';
  if (!/^\d{6,20}$/.test(appId)) throw new Error('The App ID is the number under the app’s name on developers.facebook.com (e.g. 1213600606518802).');
  if (!/^[0-9a-f]{32}$/i.test(appSecret)) throw new Error('The App Secret is 32 letters and digits (0-9, a-f): App settings › Basic › App secret › Show.');
  const check = await checkPair(appId, appSecret);
  write({ appId, appSecret, savedAt: Date.now(), check });
  return publicMeta();
}

/** Check the saved pair again. */
export async function recheckMeta() {
  const s = readMeta();
  if (!s) throw new Error('No Meta app saved yet.');
  write({ ...s, check: await checkPair(s.appId, s.appSecret) });
  return publicMeta();
}

export function clearMeta() {
  write(null);
  return publicMeta();
}
