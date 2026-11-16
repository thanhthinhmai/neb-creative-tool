/** An arm's export to Telegram: npx tsx --env-file=.env.local scripts/qc-arena/send-video.ts <runId> "<caption>" */
import { execFileSync } from 'node:child_process';
import { eq } from 'drizzle-orm';
import { db, pool } from '../../lib/db';
import { projects } from '../../lib/db/schema';
import { localPath } from '../../lib/storage';
import { sendTelegramVideo } from '../../lib/notify/telegramVideo';
(async () => {
  const [p] = await db.select().from(projects).where(eq(projects.runId, process.argv[2]));
  if (!p?.exportUrl) throw new Error('no export');
  const thumbUrl = p.exportUrl.replace(/\.mp4$/, '-tg.jpg');
  execFileSync('ffmpeg', ['-loglevel', 'error', '-y', '-ss', '0.5', '-i', localPath(p.exportUrl)!, '-frames:v', '1', '-vf', 'scale=320:-2', localPath(thumbUrl)!]);
  const [w, h] = execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', localPath(p.exportUrl)!]).toString().trim().split(',').map(Number);
  console.log(JSON.stringify(await sendTelegramVideo({ videoUrl: p.exportUrl, thumbUrl, width: w, height: h, caption: process.argv[3] })));
  await pool.end();
})().catch((e) => { console.error('FAIL', e instanceof Error ? e.message : e); process.exit(1); });
