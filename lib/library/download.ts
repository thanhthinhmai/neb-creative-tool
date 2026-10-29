import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { localPath } from '../storage';

/**
 * Files a video download hands out. Names keep the video's own name,
 * Vietnamese included: an ASCII fallback for old clients and the UTF-8 name
 * (RFC 5987) for the rest — "Áo thun" no longer becomes " thun".
 */

/** A file name safe on every OS, letters of every language kept. */
export function fileName(name: string, ext: string): string {
  const base =
    name
      .normalize('NFC')
      .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 120) || 'video';
  return `${base}.${ext}`;
}

export function contentDisposition(name: string): string {
  const ascii = name
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .replace(/[^\x20-\x7e]/g, '_')
    .replace(/"/g, "'");
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}

/** The bytes behind a public URL (/generated/…), or null when it is not a local file. */
export async function localBytes(url: string | null): Promise<Buffer | null> {
  if (!url || !url.startsWith('/') || url.includes('..')) return null;
  const clean = url.split('?')[0];
  const file = localPath(clean) ?? path.join(process.cwd(), 'public', clean);
  try {
    return await readFile(file);
  } catch {
    return null;
  }
}
