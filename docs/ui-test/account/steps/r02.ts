// @ts-nocheck
export default async ({ page, shot, log }) => {
  const r = await fetch('http://127.0.0.1:9341/json/version').then(x => x.ok).catch(() => false); // port probe only, not the app API
  if (!r) { log('9341 not up; skipping Connect'); return; }
  await page.getByRole('button', { name: 'Connect' }).first().click();
  await page.waitForTimeout(6000);
  await shot('connect-port-taken');
  log((await page.locator('body').innerText()).slice(-400));
};
