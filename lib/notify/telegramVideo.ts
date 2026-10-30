import { readFile } from 'node:fs/promises';
import { probeDuration } from '../render/ffmpeg';
import { localPath } from '../storage';
import { readSettings } from './index';

/**
 * A finished video to the Telegram chat set in Settings › Notifications.
 * Width, height, duration and a thumbnail go with it: without them Telegram
 * shows a 9:16 export at the wrong size.
 */
export async function sendTelegramVideo(args: {
  videoUrl: string;
  thumbUrl: string;
  width: number;
  height: number;
  caption?: string;
}): Promise<{ messageId: number; chat: string }> {
  const tg = readSettings().telegram;
  if (!tg) throw new Error('Telegram is not set up: add the bot and chat in Settings › Notifications.');
  const file = localPath(args.videoUrl);
  const thumb = localPath(args.thumbUrl);
  if (!file || !thumb) throw new Error('The video is not on this machine.');
  const form = new FormData();
  form.append('chat_id', tg.chatId);
  if (args.caption) form.append('caption', args.caption.slice(0, 1000));
  form.append('width', String(args.width));
  form.append('height', String(args.height));
  form.append('duration', String(Math.round(await probeDuration(file))));
  form.append('supports_streaming', 'true');
  form.append('video', new Blob([new Uint8Array(await readFile(file))], { type: 'video/mp4' }), 'video.mp4');
  form.append('thumbnail', new Blob([new Uint8Array(await readFile(thumb))], { type: 'image/jpeg' }), 'thumb.jpg');
  const res = await fetch(`https://api.telegram.org/bot${tg.token}/sendVideo`, { method: 'POST', body: form, signal: AbortSignal.timeout(180_000) });
  const j = (await res.json().catch(() => ({}))) as { ok?: boolean; description?: string; result?: { message_id: number; chat?: { title?: string } } };
  if (!j.ok) throw new Error(`Telegram refused the video: ${j.description ?? res.status}`);
  return { messageId: j.result!.message_id, chat: j.result!.chat?.title ?? 'the chat' };
}
