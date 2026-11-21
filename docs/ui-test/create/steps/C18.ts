// @ts-nocheck
export default async ({ page, shot, log }) => {
  await page.waitForTimeout(8000);
  await page.goto('http://127.0.0.1:3211/runs/90b40f26-222b-40b4-b9fc-fcad8af1ecbc'); await page.waitForTimeout(3000);
  await shot('C-run-after-review');
  const t = (await page.locator('main').innerText()).replace(/\s+/g, ' ');
  log(t.slice(0, 300)); log(t.match(/Auto-fix.{0,500}/)?.[0]); log(t.match(/Videos.{0,150}/)?.[0]);
};
