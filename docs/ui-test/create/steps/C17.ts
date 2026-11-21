// @ts-nocheck
export default async ({ page, shot, log }) => {
  await page.goto('http://127.0.0.1:3211/runs/90b40f26-222b-40b4-b9fc-fcad8af1ecbc'); await page.waitForTimeout(3000);
  await shot('C-run-during-review');
  log((await page.locator('main').innerText()).replace(/\s+/g, ' ').slice(0, 1200));
};
