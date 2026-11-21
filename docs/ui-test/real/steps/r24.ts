// @ts-nocheck
export default async ({ page, shot, log }) => {
  await page.getByRole('button', { name: /Review frames first/ }).click();
  for (let i = 0; i < 30; i++) { await page.waitForTimeout(1000); if (/\/runs\//.test(page.url())) break; }
  await page.waitForTimeout(3000);
  log(page.url()); await shot('vsl-run-start');
  let last = '';
  for (let i = 0; i < 60; i++) {
    const t = await page.locator('main').innerText();
    const lines = t.split('\n').filter(Boolean);
    const vi = lines.findIndex((l) => /Open in Editor/.test(l));
    const head = lines.slice(vi + 1, vi + 6).join(' | ').replace(/\d+m \d+s|\b\d+s\b/g, '');
    if (head !== last) { last = head; log(new Date().toISOString().slice(11, 19), head); await shot('vsl-run'); }
    if (/Frames ready for your review|failed|Failed/.test(head)) break;
    await page.waitForTimeout(8000);
  }
  log((await page.locator('main').innerText()).slice(0, 4000));
};
