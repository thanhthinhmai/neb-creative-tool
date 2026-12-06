/**
 * Try the reference discovery (lib/social/discover.ts) on a public channel and video.
 *   npx tsx scripts/try-discover.ts <channel link> [video link]
 */
import { mostReplayed, scanChannel } from '../lib/social/discover';
async function main() {
  const [channel, video] = process.argv.slice(2);
  if (channel) {
    const t = Date.now();
    const s = await scanChannel(channel, 30);
    console.log(`${s.videos.length} videos · median ${s.medianViews} views · ${Date.now() - t} ms`);
    for (const v of s.videos.slice(0, 8)) console.log(`  ${v.outlier ? '★' : ' '} ${v.score}× ${v.views} ${v.durationS}s ${v.title.slice(0, 60)} ${v.url}`);
  }
  if (video) console.log(JSON.stringify({ ...(await mostReplayed(video)), curve: undefined }));
}
main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
