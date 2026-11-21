// @ts-nocheck
export default async ({ page, shot, log }) => {
  await page.goto('http://127.0.0.1:3211/settings?tab=qc'); await page.waitForTimeout(2500);
  await shot('C-qc-settings');
  log((await page.locator('main').innerText()).replace(/\s+/g, ' ').slice(230, 3000));
  log(await page.locator('main [role=switch], main input[type=checkbox]').evaluateAll(x => x.map(e => (e.getAttribute('aria-label') || e.closest('label')?.textContent?.trim().slice(0,60) || '?') + '=' + (e.getAttribute('aria-checked') ?? e.checked))));
};
