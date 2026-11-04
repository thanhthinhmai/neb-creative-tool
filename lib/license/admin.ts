/**
 * Managing license keys, as fetch-style handlers on this install's database:
 * used by the Next routes /api/licenses (Settings › Licenses, after their own
 * owner check) and by scripts/license-server.ts under /admin (behind
 * LICENSE_ADMIN_TOKEN). Every answer that changes something carries the whole
 * list again, as the page expects.
 */
import { createLicense, deleteLicense, getLicense, listLicenses, removeDevice, updateLicense } from './issuer';
import { parseLicenseFields } from './fields';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const json = (body: unknown, status = 200) => Response.json(body, { status });
const notFound = (what: string) => json({ error: what }, 404);

export async function adminList(): Promise<Response> {
  return json({ licenses: await listLicenses() });
}

export async function adminCreate(body: unknown, createdBy: string | null): Promise<Response> {
  const f = parseLicenseFields((body ?? {}) as Record<string, unknown>, false);
  if ('error' in f) return json({ error: f.error }, 400);
  const { key, id } = await createLicense({ label: f.label!, note: f.note ?? null, maxDevices: f.maxDevices ?? 1, expiresAt: f.expiresAt ?? null, createdBy });
  return json({ key, id, licenses: await listLicenses() });
}

export async function adminUpdate(id: string, body: unknown): Promise<Response> {
  const l = UUID.test(id) ? await getLicense(id) : null;
  if (!l) return notFound('No such license key.');
  const f = parseLicenseFields((body ?? {}) as Record<string, unknown>, true);
  if ('error' in f) return json({ error: f.error }, 400);
  await updateLicense(l.id, f);
  return json({ licenses: await listLicenses() });
}

export async function adminDelete(id: string): Promise<Response> {
  const l = UUID.test(id) ? await getLicense(id) : null;
  if (!l) return notFound('No such license key.');
  await deleteLicense(l.id);
  return json({ licenses: await listLicenses() });
}

export async function adminRemoveDevice(id: string, deviceId: string): Promise<Response> {
  if (!UUID.test(id) || !UUID.test(deviceId) || !(await removeDevice(id, deviceId))) return notFound('No such computer on this key.');
  return json({ licenses: await listLicenses() });
}
