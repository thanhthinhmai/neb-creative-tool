// @ts-nocheck
export default async ({ page, shot, log }) => {
  await page.goto('http://127.0.0.1:3211/settings?tab=general'); await page.waitForTimeout(2000);
  await page.locator(`main select[aria-label="Images (default)"]`).selectOption('openai'); await page.waitForTimeout(2000);
  await page.goto('http://127.0.0.1:3211/runs/ef2a11c6-df82-4cdf-a03a-42ea7ec86251'); await page.waitForTimeout(3000);
  const t = (await page.locator('main').innerText()).replace(/\s+/g, ' ');
  log(t.match(/Estimated.{0,60}/)?.[0], '||', t.match(/Shot 1 0\.00s.{0,200}/)?.[0]);
  log((t.match(/[^.]{0,60}\$\d+\.\d\d[^.]{0,60}/g) || []).join('\n'));
  await page.goto('http://127.0.0.1:3211/editor/ef2a11c6-df82-4cdf-a03a-42ea7ec86251'); await page.waitForTimeout(3500);
  const e = (await page.locator('body').innerText()).replace(/\s+/g, ' ');
  log('EDITOR $:', (e.match(/[^.]{0,60}\$\d+\.\d\d[^.]{0,60}/g) || []).join('\n'));
};
