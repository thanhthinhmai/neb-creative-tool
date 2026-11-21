// @ts-nocheck
import { snapper } from './_snap';
export default async ({ page, shot, log }) => {
  const s = snapper(page, shot);
  for (const tab of ['general', 'backup', 'worker', 'qc']) {
    await page.goto('http://127.0.0.1:3211/settings?tab=' + tab); await page.waitForTimeout(2500);
    const t = await page.locator('main').innerText();
    log(tab, 'npm run worker:', t.includes('npm run worker'), '| worker mentions:', (t.match(/[^.]*worker[^.]*\./gi) || []).slice(0, 6));
  }
  await s('B-backup-tab');
};
