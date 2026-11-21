// @ts-nocheck
export default async ({ page, shot, log }) => {
  const t0 = Date.now();
  await page.getByRole('button', { name: /Analyse the video/ }).click();
  await page.waitForTimeout(5000); await shot('soc-analysing');
  log((await page.locator('main').innerText()).slice(0, 800));
  await page.getByText(/shots kept/).waitFor({ timeout: 400000 }).catch(() => log('no shots kept text'));
  log('took', ((Date.now() - t0) / 1000).toFixed(0), 's', page.url());
  await shot('soc-shotplan');
  log((await page.locator('main').innerText()).slice(0, 3000));
};
