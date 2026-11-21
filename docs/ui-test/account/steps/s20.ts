// @ts-nocheck
export default async ({ page, shot, log }) => {
  await page.getByRole('navigation').getByRole('link', { name: 'Settings' }).click();
  await page.waitForURL(/settings/);
  await page.waitForTimeout(1500);
  const tabs = ['General','Proxies','Pacing','Usage','QC & auto-fix','Worker','Notifications','Activity','Users','API tokens','Webhooks','Backup'];
  for (const t of tabs) {
    await page.getByRole('tab', { name: t, exact: true }).or(page.getByRole('button', { name: t, exact: true })).first().click();
    await page.waitForTimeout(2500);
    await page.evaluate(() => window.scrollTo(0, 0));
    await shot('settings-' + t);
    const txt = await page.locator('main').innerText();
    log('==== ' + t + '\n' + txt.slice(0, 1200));
  }
};
