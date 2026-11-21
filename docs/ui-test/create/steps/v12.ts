// @ts-nocheck
export default async ({ page, shot, log }) => {
  await page.getByText(/Export MP4/).first().click();
  await page.waitForTimeout(3000);
  await shot('export-start');
  for (let i = 0; i < 30; i++) {
    const t = await page.locator('body').innerText();
    const m = t.match(/(Export(ing|ed)[^\n]*|Render[^\n]*|Download[^\n]*|failed[^\n]*)/gi);
    log(i, m?.slice(0, 4));
    if (/Download|exported|ready/i.test((m || []).join(' ')) && !/Exporting/i.test((m||[]).join(' '))) break;
    await page.waitForTimeout(5000);
  }
  await shot('export-done');
};
