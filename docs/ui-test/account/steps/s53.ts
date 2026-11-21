// @ts-nocheck
export default async ({ page, shot, log }) => {
  await page.goto('http://127.0.0.1:3211/settings?tab=qc'); await page.waitForTimeout(2500);
  await shot('qc');
  const sw = page.locator('main [role=switch], main input[type=checkbox]');
  const n = await sw.count();
  const states = async () => Promise.all([...Array(n).keys()].map(async i => { const e = sw.nth(i); return (await e.getAttribute('aria-checked')) ?? String(await e.isChecked()); }));
  log('switches', n, await states());
  log(await page.locator('main button:visible').allInnerTexts());
  await sw.nth(1).click(); await page.waitForTimeout(1200);
  log('after toggle', await states(), (await page.locator('body').innerText()).slice(-150));
  await page.reload(); await page.waitForTimeout(2500);
  log('after reload', await states());
  await sw.nth(1).click(); await page.waitForTimeout(1200);
  await page.mouse.wheel(0, 900); await page.waitForTimeout(300); await shot('qc-lower');
};
