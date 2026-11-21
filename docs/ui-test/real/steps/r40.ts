// @ts-nocheck
const NAMES = ['UI test edit', 'UI test script', 'UI test bottle clone'];
export default async ({ page, shot, log }) => {
  await page.goto('http://127.0.0.1:3210/videos'); await page.waitForTimeout(3000);
  for (const name of NAMES) {
    const card = page.locator('div').filter({ has: page.getByText(name, { exact: true }) }).filter({ has: page.getByRole('button', { name: 'More' }) }).last();
    await card.getByRole('button', { name: 'More' }).click();
    await page.getByRole('menuitem', { name: 'Delete' }).click();
    const d = page.getByRole('dialog'); await d.waitFor();
    log('confirm:', (await d.innerText()).replace(/\s+/g, ' '));
    await d.getByRole('button', { name: 'Delete' }).click();
    await page.waitForTimeout(2500);
  }
  await shot('videos-after-delete');
  log((await page.locator('main').innerText()).replace(/\s+/g, ' ').slice(300, 1400));
};
