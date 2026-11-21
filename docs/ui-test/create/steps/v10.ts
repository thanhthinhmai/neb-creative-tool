// @ts-nocheck
export default async ({ page, shot, log }) => {
  await page.reload(); await page.waitForTimeout(3000);
  let last = '';
  for (let i = 0; i < 40; i++) {
    const t = await page.locator('main').innerText();
    const head = t.split('\n').slice(0, 14).join(' | ');
    if (head !== last) { log(new Date().toISOString().slice(11, 19), head.slice(0, 400)); last = head; }
    if (/Delivered|Ready to export|Open in Editor\n(?!Opens|Approve)|failed|Failed/.test(t) && i > 2) break;
    await page.waitForTimeout(6000);
  }
  await shot('v-videos');
  log((await page.locator('main').innerText()).slice(0, 2500));
};
