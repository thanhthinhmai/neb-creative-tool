// @ts-nocheck
export default async ({ page, shot, log }) => {
  await page.getByText('Bring data from the web version (optional)').click();
  await page.getByText('Updates from GitHub (optional)').click();
  await page.waitForTimeout(400);
  await shot('host-expanded');
  log(await page.locator('body').innerText());
  await page.locator('#lan').uncheck();
  log('lan', await page.locator('#lan').isChecked());
  await page.locator('#startHost').click();
  await page.waitForTimeout(1500);
  log('after start click, url:', page.url());
};
