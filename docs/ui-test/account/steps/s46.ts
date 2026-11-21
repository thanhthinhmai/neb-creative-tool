// @ts-nocheck
import path from 'node:path';
export default async ({ page, shot, log }) => {
  const dir = path.resolve('docs/ui-test/account/downloads');
  const cdp = await page.context().browser().newBrowserCDPSession();
  await cdp.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: dir, eventsEnabled: true }).then(() => log('download behaviour set')).catch(e => log('setDownloadBehavior failed', e.message));
  await page.getByRole('button', { name: 'Download backup' }).click();
  await page.waitForTimeout(500);
  await shot('acct-backup-form');
  const m = page.locator('main');
  log(await m.locator('input[type=password]').count());
  await m.locator('input[type=password]').nth(0).fill('backup-pass-1');
  await m.locator('input[type=password]').nth(1).fill('backup-pass-1');
  await shot('acct-backup-filled');
  log(await m.locator('button:visible').allInnerTexts());
};
