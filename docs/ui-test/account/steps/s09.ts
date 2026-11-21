// @ts-nocheck
export default async ({ page, shot, log }) => {
  const reqs: string[] = [];
  page.on('requestfinished', async (r) => { const res = await r.response(); reqs.push(`${res?.status()} ${r.method()} ${r.url().replace('http://127.0.0.1:3211','')}`); });
  page.on('requestfailed', (r) => reqs.push(`FAILED ${r.url()} ${r.failure()?.errorText}`));
  await page.reload();
  for (let i = 0; i < 12; i++) {
    await page.waitForTimeout(5000);
    const t = await page.locator('main').innerText();
    if (!t.includes('Checking accounts')) { log('done after', (i+1)*5, 's'); break; }
  }
  log(reqs.filter(r => !r.includes('_next')));
  await shot('accounts-later');
  log(await page.locator('main').innerText());
};
