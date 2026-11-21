// @ts-nocheck
export default async ({ page, shot, log }) => {
  for (let i = 0; i < 36; i++) {
    const t = await page.locator('main').innerText();
    const head = t.match(/(Drawing frames[^\n]*|Review[^\n]*|frames? (are )?ready[^\n]*|failed[^\n]*|Failed[^\n]*)/i)?.[0];
    if (!/Drawing frames · 0/.test(t)) { log('state', head); break; }
    await page.waitForTimeout(5000);
  }
  await shot('v-frames');
  log((await page.locator('main').innerText()).slice(0, 3000));
};
