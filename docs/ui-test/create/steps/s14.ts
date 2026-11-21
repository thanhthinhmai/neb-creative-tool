// @ts-nocheck
export default async ({ page, shot, log }) => {
  await page.getByRole('button', { name: /Retry from where it stopped/ }).click();
  let last = '';
  for (let i = 0; i < 50; i++) {
    await page.waitForTimeout(5000);
    const t = await page.locator('main').innerText();
    const head = t.split('\n').slice(4, 12).join(' | ');
    if (head !== last) { log(new Date().toISOString().slice(11, 19), head.slice(0, 300)); last = head; }
    if (/Frames ready for your review|Ready ·|failed|Failed|Clone ready|Ad ready/.test(t)) break;
  }
  await shot('s-retry');
  log((await page.locator('main').innerText()).slice(0, 2500));
};
