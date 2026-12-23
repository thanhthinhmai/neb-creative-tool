import { currentBrand } from '../db/brand';
import { dueForScan } from './score';
import { scanCandidates, scanChannelNow } from './store';
import { maybeSendDigest } from './notices';
import { hasScanSchedule, hasTermSchedule } from '../schedules/store';
import { watchPairs } from '../sales/watch';
import { lookAtNew } from '../trends/look';
import { scanTermNow, termsDue } from '../trends/store';
import { scConfigured } from './scrapecreators';

/**
 * The daily channel scan (started by instrumentation.ts in the app server):
 * every 30 minutes, up to 3 channels not scanned for a day are scanned, one
 * after another, so the numbers by day fill in without anyone pressing Scan.
 * CHANNEL_SCAN=off turns it off, and so does an enabled scan schedule
 * (/schedules, lib/schedules), which then decides when channels are scanned. The Trends
 * keywords are searched the same way, once a day each (ScrapeCreators credits), until a
 * scan schedule searches them. Each tick also sends the daily digest of
 * posts still to go out, when that notice is on (lib/channels/notices.ts).
 */

const EVERY_MS = 30 * 60_000;
const STALE_MS = 24 * 3_600_000;
const PER_TICK = 3;

let started = false;
let running = false;

async function tick(): Promise<void> {
  // A slow scan never overlaps the next tick.
  if (running || process.env.CHANNEL_SCAN === 'off') return;
  running = true;
  try {
    const brand = await currentBrand();
    if (!brand) return;
    // A scan schedule of the owner's (/schedules) replaces the built-in daily scan.
    if (!(await hasScanSchedule(brand.id)))
      for (const c of dueForScan(await scanCandidates(brand.id), new Date(), STALE_MS, PER_TICK)) await scanChannelNow(c.id);
    // Trends keywords: once a day each, a few a tick, unless a scan schedule searches them.
    if (scConfigured() && !(await hasTermSchedule(brand.id)))
      for (const t of await termsDue(brand.id, new Date(), STALE_MS, PER_TICK)) {
        await scanTermNow(t.id);
        await lookAtNew(brand.id);
        await watchPairs(brand.id);
      }
    // The day's posts still to go out, once a day when turned on (Settings › Notifications).
    await maybeSendDigest(brand.id);
  } catch {
    /* the schedule never throws (no database yet, a scan gone wrong) */
  } finally {
    running = false;
  }
}

export function startChannelScanSchedule(): void {
  if (started) return;
  started = true;
  setTimeout(() => void tick(), 3 * 60_000).unref?.();
  setInterval(() => void tick(), EVERY_MS).unref?.();
}
