/** The fields of a license key that can be set (POST /api/licenses) or changed (PATCH /api/licenses/{id}). */
export interface LicenseFields {
  label?: string;
  note?: string | null;
  maxDevices?: number;
  expiresAt?: Date | null;
  revoked?: boolean;
}

export const MAX_DEVICES = 20;

/** `partial`: only the fields present (PATCH); otherwise label is required. */
export function parseLicenseFields(body: Record<string, unknown>, partial: boolean): LicenseFields | { error: string } {
  const out: LicenseFields = {};
  if ('label' in body || !partial) {
    const label = typeof body.label === 'string' ? body.label.trim().slice(0, 80) : '';
    if (!label) return { error: 'Say who the key is for (a name).' };
    out.label = label;
  }
  if ('note' in body) out.note = typeof body.note === 'string' ? body.note.trim().slice(0, 500) || null : null;
  if ('maxDevices' in body) {
    const n = Number(body.maxDevices);
    if (!Number.isInteger(n) || n < 1 || n > MAX_DEVICES) return { error: `Computers per key: 1 to ${MAX_DEVICES}.` };
    out.maxDevices = n;
  }
  if ('expiresAt' in body) {
    if (body.expiresAt == null || body.expiresAt === '') out.expiresAt = null;
    else {
      const d = new Date(String(body.expiresAt));
      if (Number.isNaN(d.getTime())) return { error: 'expiresAt: a date (ISO), or null for never.' };
      out.expiresAt = d;
    }
  }
  if ('revoked' in body) {
    if (typeof body.revoked !== 'boolean') return { error: 'revoked: true or false.' };
    out.revoked = body.revoked;
  }
  return out;
}
