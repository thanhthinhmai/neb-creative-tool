// @ts-nocheck
export default async ({ page, shot, log }) => {
  await page.goto('http://127.0.0.1:3211/runs/90b40f26-222b-40b4-b9fc-fcad8af1ecbc');
  let last = '';
  for (let i = 0; i < 60; i++) {
    await page.waitForTimeout(5000);
    const t = (await page.locator('main').innerText()).replace(/\s+/g, ' ');
    const head = t.slice(0, 600);
    if (head !== last) { log(new Date().toISOString().slice(11, 19), head.slice(60, 600)); last = head; }
    if (/no clip is made until you approve|Failed|failed ·|Clone ready|Ready ·/.test(t) && !/Working/.test(t.slice(0, 300))) { if (i > 3) break; }
  }
  await shot('C-run-stopped');
  log('FULL', (await page.locator('main').innerText()).replace(/\s+/g, ' ').slice(0, 2500));
};
