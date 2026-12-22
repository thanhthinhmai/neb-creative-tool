import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { codexImage, CODEX_IMAGE_MODEL } from '../codex/image';
import { run as ffmpeg } from '../render/ffmpeg';
import { localPath, persistRemote, save } from '../storage';
import { activeSignal, Cancelled, throwIfCancelled } from './cancel';
import type { ImageProvider, ImageRequest, ImageResult } from './index';

/**
 * ChatGPT images without the browser: the account signed in on the Accounts
 * page (lib/codex/auth.ts), the request sent straight to the Codex endpoint
 * (lib/codex/image.ts). Many at once is fine — no window to share.
 */

/** References sent per image: the frame being recreated and the product photos. */
const MAX_REFS = Number(process.env.CODEX_MAX_REFS ?? 4);

const RATIO: Record<string, number> = { '9:16': 9 / 16, '16:9': 16 / 9, '1:1': 1 };

/** The tool draws close to the size asked (931x1690 for 1080x1920): trimmed to the exact aspect from the middle. */
export async function fitAspect(data: Buffer, aspect: string): Promise<Buffer> {
  const want = RATIO[aspect];
  if (!want) return data;
  const dir = await mkdtemp(path.join(os.tmpdir(), 'codex-fit-'));
  try {
    const src = path.join(dir, 'in.png');
    const out = path.join(dir, 'out.png');
    await writeFile(src, data);
    await ffmpeg([
      '-i', src,
      '-vf', `crop='min(iw,ih*${want})':'min(ih,iw/${want})',scale=trunc(iw/2)*2:trunc(ih/2)*2`,
      '-frames:v', '1', out,
    ]);
    return await readFile(out);
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

async function localFile(url: string): Promise<string> {
  const own = localPath(url) ?? localPath(await persistRemote(url, 'png'));
  if (!own) throw new Error(`cannot send ${url.slice(0, 80)}: not a file on this machine (a mock:// frame?)`);
  return own;
}

export class CodexImageProvider implements ImageProvider {
  readonly name = `codex:${CODEX_IMAGE_MODEL}`;
  readonly maxRefs = MAX_REFS;

  async generate(req: ImageRequest): Promise<ImageResult> {
    throwIfCancelled();
    const refs = await Promise.all((req.referenceUrls ?? []).slice(0, MAX_REFS).map(localFile));
    const prompt =
      req.negative ? `${req.prompt}. Avoid: ${req.negative}` : req.prompt;
    try {
      const out = await codexImage({ prompt, aspectRatio: req.aspectRatio, referenceFiles: refs }, activeSignal());
      throwIfCancelled();
      const fitted = await fitAspect(out.data, req.aspectRatio);
      const saved = await save({ data: fitted, ext: 'png', key: `codex|${randomUUID()}` });
      return { imageUrl: saved.url };
    } catch (err) {
      if (activeSignal()?.aborted) throw new Cancelled();
      throw err;
    }
  }
}
