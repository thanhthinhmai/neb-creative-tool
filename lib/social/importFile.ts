import { inflateRawSync } from 'node:zlib';
import { validateVideoLink } from './download';

/**
 * A file of videos to make (/create/import): one row per video — a reference
 * video link and the product (a product page link, or a name with photo links),
 * with optional kind, name and notes. CSV (comma, semicolon or tab, as Excel and
 * Google Sheets save it) or an Excel .xlsx (its first sheet). Headers are matched
 * loosely, in English or Vietnamese; the first row must be the headers.
 */

export interface ImportRow {
  /** 1-based row in the file (the header is row 1), for messages. */
  line: number;
  videoLink: string;
  productName: string;
  productLink: string;
  photoLinks: string[];
  adKind: 'social' | 'ugc' | 'vsl' | null;
  name: string;
  brief: string;
  facts: string;
  /** The image / video model as written in the file ("" = the import's own choice), and as matched (a model id, null = none). */
  imageModelText: string;
  videoModelText: string;
  imageModel: string | null;
  videoModel: string | null;
  /** Press Approve for the user as soon as it can be pressed (the clips are then made); null = the import's own choice. */
  autoApprove: boolean | null;
  /** Our channels the video is meant for, as written (handles or links, several separated by |), and as matched (channels.id). */
  channelText: string;
  channelIds: string[];
}

export const MAX_IMPORT = 100;

type Field = 'videoLink' | 'productName' | 'productLink' | 'photoLinks' | 'adKind' | 'name' | 'brief' | 'facts' | 'imageModel' | 'videoModel' | 'autoApprove' | 'channel';

/** Header words → field. Compared lower-case, accents and punctuation removed. */
const HEADERS: Record<Field, string[]> = {
  videoLink: ['video', 'video link', 'video url', 'reference', 'reference video', 'reference link', 'link video', 'video mau', 'link video mau', 'tiktok', 'mau'],
  productName: ['product', 'product name', 'ten san pham', 'san pham', 'ten sp', 'sp'],
  productLink: ['product link', 'product url', 'product page', 'link san pham', 'url san pham', 'shop link', 'link sp'],
  photoLinks: ['photos', 'photo', 'photo links', 'images', 'image links', 'anh', 'hinh', 'link anh', 'anh san pham', 'hinh anh'],
  adKind: ['kind', 'ad kind', 'type', 'loai', 'kieu'],
  name: ['name', 'video name', 'title', 'ten video', 'ten'],
  brief: ['notes', 'note', 'brief', 'angle', 'ghi chu', 'goc'],
  facts: ['facts', 'product facts', 'details', 'thong tin', 'thong tin san pham', 'mo ta'],
  imageModel: ['image model', 'model image', 'model anh', 'anh model', 'model tao anh', 'model ve anh'],
  videoModel: ['video model', 'model video', 'model tao video', 'model lam video'],
  channel: ['channel', 'channels', 'kenh', 'cac kenh', 'kenh dang', 'dang len kenh', 'dang kenh'],
  autoApprove: ['auto approve', 'auto approve video', 'autoapprove', 'approve', 'auto', 'tu duyet', 'tu duyet approve video', 'tu dong duyet', 'tu approve', 'duyet tu dong'],
};

const norm = (s: string) =>
  s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/đ/gi, 'd')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

function fieldOf(header: string): Field | null {
  const h = norm(header);
  if (!h) return null;
  for (const [field, words] of Object.entries(HEADERS) as [Field, string[]][]) if (words.includes(h)) return field;
  return null;
}

/** Rows of cells from CSV text: quotes, doubled quotes, newlines inside quotes; the delimiter guessed from the header. */
export function parseCsv(text: string): string[][] {
  const src = text.replace(/^﻿/, '');
  const firstLine = src.split(/\r?\n/, 1)[0] ?? '';
  const delim = [',', ';', '\t'].map((d) => ({ d, n: firstLine.split(d).length })).sort((a, b) => b.n - a.n)[0].d;
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quoted) {
      if (c === '"' && src[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"' && cell === '') quoted = true;
    else if (c === delim) {
      row.push(cell);
      cell = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && src[i + 1] === '\n') i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else cell += c;
  }
  if (cell !== '' || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

// ---------------------------------------------------------------- xlsx

/** The files of a zip (central directory), inflated on demand. Enough for an .xlsx: stored or deflated entries. */
function unzip(buf: Buffer): Map<string, () => Buffer> {
  const out = new Map<string, () => Buffer>();
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65_557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('This is not an Excel (.xlsx) file.');
  const count = buf.readUInt16LE(eocd + 10);
  let at = buf.readUInt32LE(eocd + 16);
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(at) !== 0x02014b50) break;
    const method = buf.readUInt16LE(at + 10);
    const size = buf.readUInt32LE(at + 20);
    const nameLen = buf.readUInt16LE(at + 28);
    const extraLen = buf.readUInt16LE(at + 30);
    const commentLen = buf.readUInt16LE(at + 32);
    const local = buf.readUInt32LE(at + 42);
    const name = buf.toString('utf8', at + 46, at + 46 + nameLen);
    out.set(name, () => {
      const dataAt = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
      const data = buf.subarray(dataAt, dataAt + size);
      if (method === 0) return Buffer.from(data);
      if (method === 8) return inflateRawSync(data);
      throw new Error('The Excel file uses a compression this reader does not know. Save it as CSV instead.');
    });
    at += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

const unescapeXml = (s: string) =>
  s.replace(/&(lt|gt|amp|quot|apos|#\d+|#x[0-9a-f]+);/gi, (m, e: string) =>
    e === 'lt' ? '<' : e === 'gt' ? '>' : e === 'amp' ? '&' : e === 'quot' ? '"' : e === 'apos' ? "'" : String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)),
  );

/** Text of every <t> in an XML fragment (rich text runs joined). */
const textOf = (xml: string) => [...xml.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map((m) => unescapeXml(m[1])).join('');

/** Column letters → 0-based index ("A" 0, "AB" 27). */
const colIndex = (ref: string) => [...ref.replace(/\d+/g, '')].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1;

/** The first sheet of an .xlsx as rows of cell text. */
export function parseXlsx(buf: Buffer): string[][] {
  const files = unzip(buf);
  const read = (name: string) => files.get(name)?.().toString('utf8') ?? null;
  const shared = (() => {
    const xml = read('xl/sharedStrings.xml');
    return xml ? [...xml.matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) => textOf(m[1])) : [];
  })();
  // The first sheet in the workbook's order (not always sheet1.xml).
  let sheetPath = 'xl/worksheets/sheet1.xml';
  const wb = read('xl/workbook.xml');
  const rels = read('xl/_rels/workbook.xml.rels');
  const firstId = wb?.match(/<sheet\b[^>]*\br:id="([^"]+)"/)?.[1];
  if (firstId && rels) {
    const target = rels.match(new RegExp(`<Relationship\\b[^>]*Id="${firstId}"[^>]*Target="([^"]+)"`))?.[1] ?? rels.match(new RegExp(`<Relationship\\b[^>]*Target="([^"]+)"[^>]*Id="${firstId}"`))?.[1];
    if (target) sheetPath = target.startsWith('/') ? target.slice(1) : `xl/${target.replace(/^\.\//, '')}`;
  }
  const sheet = read(sheetPath);
  if (!sheet) throw new Error('The Excel file has no sheet to read.');
  const rows: string[][] = [];
  for (const r of sheet.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
    const cells: string[] = [];
    for (const c of r[1].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const attrs = c[1];
      const body = c[2] ?? '';
      const ref = attrs.match(/\br="([A-Z]+\d+)"/)?.[1];
      const type = attrs.match(/\bt="([^"]+)"/)?.[1];
      const v = body.match(/<v>([\s\S]*?)<\/v>/)?.[1];
      let text = '';
      if (type === 's') text = shared[Number(v)] ?? '';
      else if (type === 'inlineStr') text = textOf(body);
      else if (v !== undefined) text = unescapeXml(v);
      const at = ref ? colIndex(ref) : cells.length;
      while (cells.length < at) cells.push('');
      cells[at] = text;
    }
    rows.push(cells);
  }
  return rows;
}

// ---------------------------------------------------------------- rows

/** A link to a picture itself (by its extension, or an image host's path), not to a page. */
export const isImageLink = (u: string) => /\.(jpe?g|png|webp|gif|avif)(\?|#|$)/i.test(u);

const urlsIn = (s: string) => s.match(/https?:\/\/[^\s,;|"'<>]+/gi) ?? [];

/** yes / no in English or Vietnamese (có, không, x, 1, true…); null when empty or unclear. */
function yesNo(s: string): boolean | null {
  const v = norm(s);
  if (!v) return null;
  if (['yes', 'y', 'true', '1', 'x', 'on', 'co', 'auto', 'tu dong', 'tu duyet', 'ok', 'duyet'].includes(v)) return true;
  if (['no', 'n', 'false', '0', 'off', 'khong', 'ko', 'k', 'tay', 'thu cong', 'manual'].includes(v)) return false;
  return null;
}

/** A model option as the pickers list it (lib/providers/catalog.ts ModelOption). */
export interface ModelChoice {
  id: string;
  label: string;
  available: boolean;
  hint?: string;
}

/**
 * The model a cell names: its id ("flow:Nano Banana 2.1", "openai"), its label as the picker shows
 * it ("Google Flow · Nano Banana 2.1") or the end of it ("Nano Banana 2.1", "Omni 1.2 Flash").
 * Empty or "default" = null (the import's own choice). A name that fits several, or none, is a problem.
 */
export function matchModel(text: string, options: ModelChoice[], what: 'image' | 'video'): { id: string | null; problem: string | null } {
  const v = norm(text);
  if (!v || v === 'default' || v === 'mac dinh') return { id: null, problem: null };
  // "Default" is not matched by name: its label carries the default model's name ("Omni 1.2 Flash
  // (Google Flow)"), which made that name fit two options. Empty or "default" picks it (above).
  const list = options.filter((o) => o.id !== 'default');
  const words = (s: string) => ` ${norm(s)} `;
  // Best fit first: the id or the whole label, then whole words at the end of the label, then
  // whole words anywhere ("gpt image" is in "OpenAI · gpt-image-2.5", not in "ChatGPT Images"),
  // then any part of the label or id.
  const tiers = [
    (o: ModelChoice) => o.id.toLowerCase() === text.trim().toLowerCase() || norm(o.id) === v || norm(o.label) === v,
    (o: ModelChoice) => words(o.label).endsWith(` ${v} `),
    (o: ModelChoice) => words(o.label).includes(` ${v} `) || words(o.id).includes(` ${v} `),
    (o: ModelChoice) => norm(o.label).includes(v) || norm(o.id).includes(v),
  ];
  const loose = tiers.map((t) => list.filter(t)).find((hits) => hits.length) ?? [];
  const names = list.map((o) => o.label).join(', ');
  if (!loose.length) return { id: null, problem: `unknown ${what} model "${text}" (use one of: ${names})` };
  if (loose.length > 1) return { id: null, problem: `${what} model "${text}" fits several (${loose.map((o) => o.label).join(' / ')}): write it in full` };
  const o = loose[0];
  if (!o.available) return { id: o.id, problem: `${o.label}: ${o.hint ?? 'not ready'}` };
  return { id: o.id, problem: null };
}

function kindOf(s: string): ImportRow['adKind'] {
  const k = norm(s);
  if (!k) return null;
  if (k.includes('ugc')) return 'ugc';
  if (k.includes('vsl') || k.includes('script')) return 'vsl';
  if (k.includes('social')) return 'social';
  return null;
}

/** The file's rows as videos to make; problems per row, and for the file as a whole. */
export function readImport(buf: Buffer, fileName: string): { rows: ImportRow[]; problems: string[] } {
  const isXlsx = /\.xlsx$/i.test(fileName) || buf.subarray(0, 2).toString('latin1') === 'PK';
  if (/\.xls$/i.test(fileName)) throw new Error('Old Excel files (.xls) are not read: save it as .xlsx or CSV.');
  const table = (isXlsx ? parseXlsx(buf) : parseCsv(buf.toString('utf8'))).filter((r) => r.some((c) => c.trim()));
  if (table.length < 2) throw new Error('The file has no rows under its header row.');
  const header = table[0].map(fieldOf);
  const problems: string[] = [];
  if (!header.includes('videoLink')) problems.push('No reference video column: name one "Video link" (or "Link video mẫu").');
  if (!header.includes('productName') && !header.includes('productLink')) problems.push('No product column: add "Product name" and/or "Product link".');
  const unknown = table[0].filter((h, i) => h.trim() && !header[i]);
  if (unknown.length) problems.push(`Columns not used: ${unknown.join(', ')}.`);
  const rows: ImportRow[] = [];
  for (const [i, cells] of table.slice(1).entries()) {
    const get = (f: Field) => {
      const at = header.indexOf(f);
      return at >= 0 ? (cells[at] ?? '').trim() : '';
    };
    rows.push({
      line: i + 2,
      videoLink: urlsIn(get('videoLink'))[0] ?? get('videoLink'),
      productName: get('productName').slice(0, 140),
      // A picture put in the product column (a .jpg link, not a shop page) is a product photo: read
      // as a page it gave no photos and the row failed (2026-11-21, the owner's own file).
      productLink: urlsIn(get('productLink')).find((u) => !isImageLink(u)) ?? '',
      photoLinks: [...urlsIn(get('productLink')).filter(isImageLink), ...urlsIn(get('photoLinks'))].filter((u, k, all) => all.indexOf(u) === k).slice(0, 10),
      adKind: kindOf(get('adKind')),
      name: get('name').slice(0, 140),
      brief: get('brief').slice(0, 2000),
      facts: get('facts').slice(0, 4000),
      imageModelText: get('imageModel').slice(0, 120),
      videoModelText: get('videoModel').slice(0, 120),
      imageModel: null,
      videoModel: null,
      autoApprove: yesNo(get('autoApprove')),
      channelText: get('channel').slice(0, 500),
      channelIds: [],
    });
  }
  if (rows.length > MAX_IMPORT) problems.push(`${rows.length} rows: at most ${MAX_IMPORT} videos in one import.`);
  return { rows, problems };
}

/** What is wrong with one row (empty = it can be made). */
export function rowProblems(r: Pick<ImportRow, 'videoLink' | 'productName' | 'productLink' | 'photoLinks'>, validLink: (link: string) => string | null): string[] {
  const out: string[] = [];
  if (!r.videoLink) out.push('no reference video link');
  else {
    const bad = validLink(r.videoLink);
    if (bad) out.push(bad);
  }
  if (!r.productName && !r.productLink) out.push('no product name or product link');
  if (!r.photoLinks.length && !r.productLink) out.push('no photo links and no product link to read photos from');
  return out;
}

/** The sample file offered for download: the headers and two example rows. */
export const SAMPLE_CSV = [
  'Video link,Product name,Product link,Photo links,Kind,Video name,Notes,Image model,Video model,Auto approve,Channel',
  'https://www.tiktok.com/@shop/video/7300000000000000000,Linen shirt,https://example.com/products/linen-shirt,,Social,Linen shirt · summer,Light and breathable,Nano Banana 2.1,Omni 1.2 Flash,yes,@ourbrand',
  'https://www.instagram.com/reel/AbCdEf/,Ceramic mug,,https://example.com/mug-1.jpg https://example.com/mug-2.jpg,UGC,,,default,default,no,https://www.tiktok.com/@ourbrand | https://www.youtube.com/@ourbrand',
].join('\r\n');

/** A reference link checked the way POST /api/social does: null when fine, else why not. */
export function linkProblem(link: string): string | null {
  try {
    validateVideoLink(link);
    return null;
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
}
