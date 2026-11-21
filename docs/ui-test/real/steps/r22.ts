// @ts-nocheck
export default async ({ page, shot, log }) => {
  await page.getByText('Default · OpenAI · gpt-image-2.5-sunburst').click(); await page.waitForTimeout(800);
  await page.locator('[role=listbox]').getByText('Google Flow · Nano Banana Pro').click(); await page.waitForTimeout(1000);
  await page.getByRole('button', { name: 'Calm' }).click().catch(() => log('no calm button'));
  await page.waitForTimeout(1500);
  const t = await page.locator('main').innerText();
  log(t.slice(t.indexOf('Image model'), t.indexOf('Runs')));
  await shot('vsl-models');
};
