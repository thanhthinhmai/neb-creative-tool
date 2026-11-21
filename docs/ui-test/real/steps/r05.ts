// @ts-nocheck
export default async ({ page, shot, log }) => {
  await page.waitForTimeout(3000);
  const t = await page.locator('main').innerText();
  log(t.slice(0, 3000));
  await shot('cw-final');
};
