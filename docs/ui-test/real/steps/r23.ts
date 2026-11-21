// @ts-nocheck
export default async ({ page, shot, log }) => {
  await page.getByRole('button', { name: /Create VSL/ }).click();
  for (let i = 0; i < 90; i++) {
    await page.waitForTimeout(2000);
    const t = await page.locator('main').innerText();
    if (/Review frames first|Stop run/.test(t)) break;
  }
  await shot('vsl-after-create');
  log(page.url());
  log((await page.locator('main').innerText()).slice(0, 3000));
};
