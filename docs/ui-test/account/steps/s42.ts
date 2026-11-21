// @ts-nocheck
export default async ({ page, shot, log }) => {
  const m = page.locator('main');
  await m.getByLabel('Name').first().fill('uitest token');
  await m.getByRole('button', { name: 'Make token' }).click();
  await page.waitForTimeout(1500);
  await shot('token-made');
  const t = await m.innerText();
  log(t.slice(t.indexOf('API tokens\n\nLet'), t.indexOf('For agents')).replace(/ct_[A-Za-z0-9_-]{8,}/g, 'ct_<redacted>'));
  log(await page.locator('[role=dialog]').innerText().catch(() => 'no dialog').then(s => s.replace(/ct_[A-Za-z0-9_-]{8,}/g, 'ct_<redacted>')));
};
