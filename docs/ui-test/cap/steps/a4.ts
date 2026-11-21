// @ts-nocheck
// Sets auto-fix switches by label regex -> desired state from env SW (JSON [[regex, bool], ...]) and Tries per frame (TRIES).
export default async ({ page, shot, log }) => {
  await page.goto('http://127.0.0.1:3210/settings?tab=qc'); await page.waitForTimeout(3500);
  for (const [src, want] of JSON.parse(process.env.SW)) {
    const sw = page.getByRole('switch', { name: new RegExp(src) }).first();
    const cur = (await sw.getAttribute('aria-checked')) === 'true';
    if (cur !== want) { await sw.click(); await page.waitForTimeout(1500); }
    log(src, cur, '->', (await sw.getAttribute('aria-checked')));
  }
  if (process.env.TRIES) {
    const input = page.getByText('Tries per frame or clip', { exact: true }).locator('xpath=ancestor::*[.//input][1]').locator('input');
    await input.fill(process.env.TRIES);
    await page.getByRole('button', { name: 'Save limits' }).click(); await page.waitForTimeout(1500);
  }
  await shot('a4-settings');
};
