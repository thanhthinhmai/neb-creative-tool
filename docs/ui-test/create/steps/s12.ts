// @ts-nocheck
export default async ({ page, shot, log }) => {
  await page.getByRole('button', { name: /Create VSL/ }).click();
  for (let i = 0; i < 30; i++) {
    await page.waitForTimeout(2000);
    const t = await page.locator('main').innerText();
    if (/Stop run/.test(t)) break;
  }
  log(page.url());
  await shot('s-run-started');
  log((await page.locator('main').innerText()).slice(0, 1500));
};
