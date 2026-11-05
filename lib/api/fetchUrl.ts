import { lookup as dnsLookup, type LookupAddress } from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import { isIP, type LookupFunction } from 'node:net';
import { NextResponse } from 'next/server';

/**
 * Upload by URL: every file field of the API also takes an http(s) link, which
 * is downloaded here and handed to the route as if it had been uploaded.
 *
 * The server fetches what a caller names, so the fetch is kept off our own
 * network (SSRF): http/https only, every address the host resolves to must be
 * public (no loopback, private, link-local — the cloud metadata address —,
 * CGNAT, multicast …), checked again on each of at most 3 redirects and on the
 * connection itself (the check sits in the socket's DNS lookup, so a name that
 * answers differently the second time cannot slip through). 30 s in all, and
 * reading stops past the size limit.
 */

export class UploadError extends Error {
  readonly status = 400;
}

/** The 400 for a bad upload or URL, or null when `err` is something else (rethrow it). */
export function uploadErrorResponse(err: unknown): NextResponse | null {
  return err instanceof UploadError ? NextResponse.json({ error: err.message }, { status: 400 }) : null;
}

/**
 * Run the form's file reads (formFile / formFiles); a bad upload or URL comes
 * back as its 400 response. Usage:
 *   const up = await readUploads(() => formFiles(form, 'photos', limits));
 *   if (up instanceof Response) return up;
 */
export async function readUploads<T>(read: () => Promise<T>): Promise<T | NextResponse> {
  try {
    return await read();
  } catch (err) {
    const res = uploadErrorResponse(err);
    if (res) return res;
    throw err;
  }
}

export type UploadKind = 'image' | 'video' | 'audio' | 'file';

export interface UploadLimits {
  maxBytes: number;
  /** What the file may be: MIME types, or prefixes ending in "/" ("image/"). Default: from `kind`. */
  accept?: string[];
  kind: UploadKind;
}

const TIMEOUT_MS = 30_000;
const MAX_REDIRECTS = 3;
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36';

// ---------------------------------------------------------------- addresses

const V4_BLOCKED: [string, number][] = [
  ['0.0.0.0', 8], // "this network", 0.0.0.0
  ['10.0.0.0', 8],
  ['100.64.0.0', 10], // CGNAT
  ['127.0.0.0', 8],
  ['169.254.0.0', 16], // link-local, cloud metadata (169.254.169.254)
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4], // multicast
  ['240.0.0.0', 4], // reserved, broadcast
];

const v4ToInt = (ip: string) => ip.split('.').reduce((n, part) => (n << 8) + Number(part), 0) >>> 0;

function v4Blocked(ip: string): boolean {
  const n = v4ToInt(ip);
  return V4_BLOCKED.some(([base, bits]) => {
    const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
    return (n & mask) === (v4ToInt(base) & mask);
  });
}

/** The 16 bytes of an IPv6 address (with an embedded dotted IPv4 tail allowed). */
function v6Bytes(ip: string): number[] {
  let s = ip.split('%')[0].toLowerCase();
  const tail: number[] = [];
  const dotted = s.match(/(\d+\.\d+\.\d+\.\d+)$/);
  if (dotted) {
    tail.push(...dotted[1].split('.').map(Number));
    s = s.slice(0, -dotted[1].length) + '0:0';
  }
  const [head, rest] = s.split('::');
  const parse = (p: string | undefined) => (p ? p.split(':').filter(Boolean).map((h) => parseInt(h, 16)) : []);
  const a = parse(head);
  const b = parse(rest);
  const groups = rest === undefined ? a : [...a, ...Array(8 - a.length - b.length).fill(0), ...b];
  const bytes = groups.flatMap((g) => [(g >> 8) & 0xff, g & 0xff]);
  if (tail.length) bytes.splice(12, 4, ...tail);
  return bytes;
}

function v6Blocked(ip: string): boolean {
  const b = v6Bytes(ip);
  if (b.length !== 16) return true;
  const zeroTo = (n: number) => b.slice(0, n).every((x) => x === 0);
  const v4 = () => b.slice(12).join('.');
  if (zeroTo(16)) return true; // ::
  if (zeroTo(15) && b[15] === 1) return true; // ::1
  if (zeroTo(10) && b[10] === 0xff && b[11] === 0xff) return v4Blocked(v4()); // ::ffff:a.b.c.d
  if (zeroTo(12)) return true; // ::a.b.c.d (deprecated IPv4-compatible)
  if (b[0] === 0x00 && b[1] === 0x64 && b[2] === 0xff && b[3] === 0x9b) return v4Blocked(v4()); // 64:ff9b::/96 NAT64
  if (b[0] === 0x20 && b[1] === 0x02) return v4Blocked(b.slice(2, 6).join('.')); // 2002::/16 6to4
  if ((b[0] & 0xfe) === 0xfc) return true; // fc00::/7 unique local
  if (b[0] === 0xfe && (b[1] & 0xc0) === 0x80) return true; // fe80::/10 link-local
  if (b[0] === 0xfe && (b[1] & 0xc0) === 0xc0) return true; // fec0::/10 site-local (old)
  if (b[0] === 0xff) return true; // multicast
  if (b[0] === 0x20 && b[1] === 0x01 && b[2] === 0x0d && b[3] === 0xb8) return true; // 2001:db8::/32 documentation
  return false;
}

/** True when the address is not on the public internet (or is not an address). */
export function isBlockedAddress(ip: string): boolean {
  const v = isIP(ip);
  if (v === 4) return v4Blocked(ip);
  if (v === 6) return v6Blocked(ip);
  return true;
}

const short = (url: string) => (url.length > 120 ? `${url.slice(0, 117)}…` : url);

/** A DNS lookup for the socket that refuses names with any non-public address. */
const safeLookup: LookupFunction = (hostname, options, callback) => {
  dnsLookup(hostname, { all: true, family: options.family }, (err, addrs) => {
    if (err) return callback(err, '', 0);
    const list = addrs as LookupAddress[];
    if (!list.length) return callback(new Error(`${hostname} has no address`), '', 0);
    const bad = list.find((a) => isBlockedAddress(a.address));
    if (bad) {
      const e = Object.assign(new Error(`${hostname} points to a private or local address`), { code: 'EBLOCKED' });
      return callback(e, '', 0);
    }
    if (options.all) return (callback as unknown as (e: null, a: LookupAddress[]) => void)(null, list);
    callback(null, list[0].address, list[0].family);
  });
};

/** Resolve the host now and refuse it when any address is not public. Throws UploadError. */
export async function assertPublicUrl(raw: string): Promise<URL> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new UploadError(`Not a URL: ${short(raw)}`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new UploadError(`Only http(s) URLs can be downloaded: ${short(raw)}`);
  if (url.username || url.password) throw new UploadError(`A URL with a user name or password cannot be downloaded: ${short(raw)}`);
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (isIP(host)) {
    if (isBlockedAddress(host)) throw new UploadError(`Could not download ${short(raw)}: that is a private or local address.`);
    return url;
  }
  if (/^localhost$|\.localhost$|\.local$|\.internal$/i.test(host)) throw new UploadError(`Could not download ${short(raw)}: that is a private or local address.`);
  const addrs = await new Promise<LookupAddress[]>((resolve, reject) => dnsLookup(host, { all: true }, (e, a) => (e ? reject(e) : resolve(a)))).catch(() => null);
  if (!addrs?.length) throw new UploadError(`Could not download ${short(raw)}: the host ${host} was not found.`);
  if (addrs.some((a) => isBlockedAddress(a.address))) throw new UploadError(`Could not download ${short(raw)}: that is a private or local address.`);
  return url;
}

// ---------------------------------------------------------------- types

const GENERIC = new Set(['', 'application/octet-stream', 'binary/octet-stream', 'application/binary', 'application/x-download', 'application/force-download', 'application/unknown', 'text/plain']);
const ALIASES: Record<string, string> = { 'image/jpg': 'image/jpeg', 'image/pjpeg': 'image/jpeg', 'audio/mp3': 'audio/mpeg', 'audio/x-mp3': 'audio/mpeg', 'audio/x-mpeg': 'audio/mpeg', 'audio/m4a': 'audio/x-m4a', 'audio/wave': 'audio/wav', 'audio/vnd.wave': 'audio/wav' };
const EXT: Record<string, string> = {
  'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif', 'image/avif': 'avif', 'image/heic': 'heic',
  'video/mp4': 'mp4', 'video/quicktime': 'mov', 'video/webm': 'webm',
  'audio/mpeg': 'mp3', 'audio/mp4': 'm4a', 'audio/x-m4a': 'm4a', 'audio/wav': 'wav', 'audio/x-wav': 'wav', 'audio/aac': 'aac', 'audio/ogg': 'ogg', 'audio/flac': 'flac',
  'text/csv': 'csv',
};
const BY_EXT: Record<string, string> = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif', mp4: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm', mp3: 'audio/mpeg', m4a: 'audio/x-m4a', wav: 'audio/wav', aac: 'audio/aac', csv: 'text/csv' };

const ascii = (b: Buffer, from: number, to: number) => b.subarray(from, to).toString('latin1');

/** The type the first bytes show, for images, video and audio; null when unknown. */
export function sniffType(b: Buffer): string | null {
  if (b.length < 12) return null;
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b[0] === 0x89 && ascii(b, 1, 4) === 'PNG') return 'image/png';
  if (ascii(b, 0, 4) === 'GIF8') return 'image/gif';
  if (ascii(b, 0, 4) === 'RIFF' && ascii(b, 8, 12) === 'WEBP') return 'image/webp';
  if (ascii(b, 0, 4) === 'RIFF' && ascii(b, 8, 12) === 'WAVE') return 'audio/wav';
  if (ascii(b, 4, 8) === 'ftyp') {
    const brand = ascii(b, 8, 12);
    if (brand === 'avif' || brand === 'avis') return 'image/avif';
    if (/^hei|^mif1|^msf1/.test(brand)) return 'image/heic';
    if (brand === 'qt  ') return 'video/quicktime';
    if (/^M4A|^M4B/.test(brand)) return 'audio/x-m4a';
    return 'video/mp4';
  }
  if (b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) return 'video/webm';
  if (ascii(b, 0, 3) === 'ID3') return 'audio/mpeg';
  if (b[0] === 0xff && (b[1] & 0xf6) === 0xf0) return 'audio/aac'; // ADTS
  if (b[0] === 0xff && (b[1] & 0xe0) === 0xe0) return 'audio/mpeg'; // MPEG frame sync
  if (ascii(b, 0, 4) === 'OggS') return 'audio/ogg';
  if (ascii(b, 0, 4) === 'fLaC') return 'audio/flac';
  return null;
}

const acceptOf = (l: UploadLimits) => l.accept ?? (l.kind === 'file' ? [] : [`${l.kind}/`]);
const accepted = (type: string, accept: string[]) => !accept.length || accept.some((a) => (a.endsWith('/') ? type.startsWith(a) : type === a));
const kindWord: Record<UploadKind, string> = { image: 'an image', video: 'a video', audio: 'an audio file', file: 'an accepted file' };
const mb = (n: number) => (n >= 1024 * 1024 ? `${Math.round(n / (1024 * 1024))}MB` : `${Math.max(1, Math.round(n / 1024))}KB`);

function nameFrom(url: URL, disposition: string | null, type: string): string {
  const fromHeader = disposition?.match(/filename\*=(?:UTF-8'')?([^;]+)|filename="?([^";]+)"?/i);
  let name = '';
  try {
    name = decodeURIComponent((fromHeader?.[1] ?? fromHeader?.[2] ?? url.pathname.split('/').pop() ?? '').trim());
  } catch {
    name = '';
  }
  name = name.replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').slice(0, 120) || 'download';
  const ext = EXT[type];
  if (ext && !new RegExp(`\\.${ext}$`, 'i').test(name)) name = `${name.replace(/\.[a-z0-9]{1,5}$/i, '')}.${ext}`;
  return name;
}

// ---------------------------------------------------------------- fetch

interface Got {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: Buffer;
}

function get(url: URL, maxBytes: number, deadline: number, label: string, sizeWord: string): Promise<Got> {
  return new Promise((resolve, reject) => {
    const lib = url.protocol === 'https:' ? https : http;
    const req = lib.request(
      url,
      {
        method: 'GET',
        lookup: safeLookup,
        headers: { 'user-agent': UA, accept: '*/*', 'accept-encoding': 'identity' },
        timeout: Math.max(1, deadline - Date.now()),
      },
      (res) => {
        const status = res.statusCode ?? 0;
        if (status >= 300 && status < 400 && res.headers.location) {
          res.resume();
          return resolve({ status, headers: res.headers, body: Buffer.alloc(0) });
        }
        if (status < 200 || status >= 300) {
          res.resume();
          return resolve({ status, headers: res.headers, body: Buffer.alloc(0) });
        }
        const declared = Number(res.headers['content-length']);
        if (Number.isFinite(declared) && declared > maxBytes) {
          req.destroy();
          return reject(new UploadError(`${label} is over ${sizeWord}.`));
        }
        const chunks: Buffer[] = [];
        let size = 0;
        res.on('data', (c: Buffer) => {
          size += c.length;
          if (size > maxBytes) {
            req.destroy();
            reject(new UploadError(`${label} is over ${sizeWord}.`));
            return;
          }
          chunks.push(c);
        });
        res.on('end', () => resolve({ status, headers: res.headers, body: Buffer.concat(chunks) }));
        res.on('error', reject);
      },
    );
    const timer = setTimeout(() => req.destroy(new Error('timed out after 30 s')), Math.max(1, deadline - Date.now()));
    req.on('timeout', () => req.destroy(new Error('timed out after 30 s')));
    req.on('error', reject);
    req.on('close', () => clearTimeout(timer));
    req.end();
  });
}

/**
 * Download `raw` as an upload: a File with a name, a type and the bytes.
 * Throws UploadError with a message to show ("Could not download https://…: 404",
 * "… is not an image", "… is over 15MB").
 */
export async function fetchUpload(raw: string, limits: UploadLimits): Promise<File> {
  const deadline = Date.now() + TIMEOUT_MS;
  const accept = acceptOf(limits);
  const label = short(raw);
  const sizeWord = mb(limits.maxBytes);
  let url = await assertPublicUrl(raw.trim());
  for (let hop = 0; ; hop++) {
    let got: Got;
    try {
      got = await get(url, limits.maxBytes, deadline, label, sizeWord);
    } catch (err) {
      if (err instanceof UploadError) throw err;
      const e = err as NodeJS.ErrnoException;
      const why = e.code === 'EBLOCKED' ? 'that is a private or local address' : e.message || String(err);
      throw new UploadError(`Could not download ${label}: ${why}.`);
    }
    if (got.status >= 300 && got.status < 400 && got.headers.location) {
      if (hop >= MAX_REDIRECTS) throw new UploadError(`Could not download ${label}: more than ${MAX_REDIRECTS} redirects.`);
      const next = new URL(got.headers.location, url).toString();
      url = await assertPublicUrl(next).catch((err: Error) => {
        throw new UploadError(`Could not download ${label}: it redirects to ${short(next)}, which ${/private or local/.test(err.message) ? 'is a private or local address' : 'cannot be downloaded'}.`);
      });
      continue;
    }
    if (got.status < 200 || got.status >= 300) throw new UploadError(`Could not download ${label}: ${got.status}`);
    const header = String(got.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase();
    let type = ALIASES[header] ?? header;
    if (!accepted(type, accept) || GENERIC.has(type)) {
      // A generic or wrong label: what the bytes are decides (images, video, audio), then the extension.
      const sniffed = sniffType(got.body);
      const byExt = BY_EXT[url.pathname.split('.').pop()?.toLowerCase() ?? ''];
      const guess = sniffed ?? (GENERIC.has(type) ? byExt : undefined);
      if (guess && accepted(guess, accept)) type = guess;
    }
    if (!accepted(type, accept) || (GENERIC.has(type) && accept.length)) throw new UploadError(`${label} is not ${kindWord[limits.kind]}${type ? ` (${type})` : ''}.`);
    if (!got.body.length) throw new UploadError(`${label} is empty.`);
    return new File([new Uint8Array(got.body)], nameFrom(url, String(got.headers['content-disposition'] ?? '') || null, type), { type });
  }
}

// ---------------------------------------------------------------- form fields

const isUrlString = (v: FormDataEntryValue): v is string => typeof v === 'string' && v.trim() !== '';

function checkUrl(field: string, v: string) {
  if (!/^https?:\/\//i.test(v.trim())) throw new UploadError(`"${field}" takes a file or an http(s) URL.`);
}

/**
 * The files of a form field, uploaded or given as URLs (downloaded with the
 * same limits). Empty entries are skipped. `take`: only the first that many
 * are used; `max`: more entries than that are refused before anything is downloaded.
 */
export async function formFiles(form: FormData | null | undefined, field: string, limits: UploadLimits & { max?: number; take?: number }): Promise<File[]> {
  const entries = (form?.getAll(field) ?? []).filter((v) => (v instanceof File ? v.size > 0 : isUrlString(v))).slice(0, limits.take);
  if (limits.max !== undefined && entries.length > limits.max) throw new UploadError(`At most ${limits.max} files in "${field}".`);
  for (const v of entries) if (typeof v === 'string') checkUrl(field, v);
  return Promise.all(entries.map((v) => (typeof v === 'string' ? fetchUpload(v.trim(), limits) : Promise.resolve(v))));
}

/** One file of a form field, uploaded or given as a URL; null when the field is empty. */
export async function formFile(form: FormData | null | undefined, field: string, limits: UploadLimits): Promise<File | null> {
  const v = form?.get(field);
  if (v instanceof File) return v.size > 0 ? v : null;
  if (!v || !isUrlString(v)) return null;
  checkUrl(field, v);
  return fetchUpload(v.trim(), limits);
}

/**
 * The request's fields as a form: multipart / urlencoded as sent, or a JSON
 * object turned into one (a list of values = the field repeated, a list of
 * objects or an object = one JSON field; numbers and booleans
 * as text; null left out). Agents that only send JSON (ChatGPT Actions) give
 * file fields as http(s) URLs, which formFile / formFiles download. Null when
 * the body is neither.
 */
export async function readForm(req: Request): Promise<FormData | null> {
  const type = req.headers.get('content-type') ?? '';
  if (!/application\/json/i.test(type)) return req.formData().catch(() => null);
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
  const form = new FormData();
  for (const [k, v] of Object.entries(body as Record<string, unknown>)) {
    // A list of objects (a batch's "items") is one JSON field, as the form sends it; a list of URLs repeats the field.
    const many = Array.isArray(v) && !v.some((x) => x !== null && typeof x === 'object');
    for (const item of many ? (v as unknown[]) : [v]) {
      if (item === null || item === undefined) continue;
      form.append(k, typeof item === 'object' ? JSON.stringify(item) : String(item));
    }
  }
  return form;
}
