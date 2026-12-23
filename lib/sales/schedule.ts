import { currentBrand } from '../db/brand';
import { readOwn } from './ownSystem';
import { lastTry, syncOwn, syncShopify } from './store';

/**
 * What is connected (Shopify, the own order system) is read by itself about twice a day (started by
 * instrumentation.ts in the app server). A failed read waits as long as a good
 * one; its reason shows on Products › Best sellers.
 */

const EVERY_MS = 30 * 60_000;
const STALE_MS = 12 * 3_600_000;

let started = false;

async function tick(): Promise<void> {
  try {
    const brand = await currentBrand();
    if (!brand) return;
    const old = (at: number) => Date.now() - at >= STALE_MS;
    const at = await lastTry(brand.id);
    if (at !== undefined && old(at?.getTime() ?? 0)) await syncShopify(brand.id).catch(() => {});
    const own = readOwn();
    if (own?.check?.ok && old(own.read?.at ?? 0)) await syncOwn(brand.id);
  } catch {
    /* kept for the page; no database yet: next time */
  }
}

export function startSalesSchedule(): void {
  if (started) return;
  started = true;
  setTimeout(() => void tick(), 4 * 60_000).unref?.();
  setInterval(() => void tick(), EVERY_MS).unref?.();
}
