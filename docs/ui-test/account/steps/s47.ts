// @ts-nocheck
import path from 'node:path';
import { readdirSync } from 'node:fs';
export default async ({ page, shot, log }) => {
  const dir = path.resolve('docs/ui-test/account/downloads');
  const cdp = await page.context().browser().newBrowserCDPSession();
  await cdp.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: dir, eventsEnabled: true });
  await page.locator('main').getByRole('button', { name: 'Download', exact: true }).click();
  await page.waitForTimeout(5000);
  await shot('acct-backup-done');
  log(readdirSync(dir));
  const t = await page.locator('main').innerText();
  log(t.slice(t.indexOf('Accounts and settings'), t.indexOf('Accounts and settings') + 600));
};
