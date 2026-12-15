import { currentBrand } from '../db/brand';
import { dueForScan } from './score';
import { scanCandidates, scanChannelNow } from './store';

/**
 * The daily channel scan (started by instrumentation.ts in the app server):
 * every 30 minutes, up to 3 channels not scanned for a day are scanned, one
 * after another, so the numbers by day fill in without anyone pressing Scan.
 * CHANNEL_SCAN=off turns it off.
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
    for (const c of dueForScan(await scanCandidates(brand.id), new Date(), STALE_MS, PER_TICK)) await scanChannelNow(c.id);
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
