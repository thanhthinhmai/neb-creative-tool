// @ts-nocheck
async function menuFor(page, text) {
  const row = page.getByText(text, { exact: true }).first();
  await row.scrollIntoViewIfNeeded();
  await page.getByRole('button', { name: `More for ${text}` }).click();
  await page.waitForTimeout(400);
}
export default async ({ page, shot, log }) => {
  await page.keyboard.press('Escape');
  const xai = page.locator('div').filter({ has: page.getByText('Grok video (xAI)', { exact: true }) }).filter({ has: page.getByRole('button', { name: 'Add key' }) }).last();
  await xai.getByRole('button', { name: 'Add key' }).click();
  const d = page.locator('[role=dialog]');
  await d.waitFor();
  log(await d.innerText());
  await d.locator('input[type=password]').fill('xai-SECONDFAKEUITEST1111111111111111');
  await d.locator('input[placeholder^=Name]').fill('uitest fake 2');
  await d.getByRole('button', { name: /Test and add/ }).click();
  await d.waitFor({ state: 'detached', timeout: 20000 });
  await page.waitForTimeout(800);
  await menuFor(page, 'uitest fake 2');
  await shot('key2-menu');
  log(await page.locator('[role=menu]').innerText());
  await page.getByRole('menuitem', { name: 'Move to top' }).click();
  await page.waitForTimeout(1500);
  await shot('key2-moved');
  const t = await page.locator('main').innerText();
  log(t.slice(t.indexOf('Grok video (xAI)'), t.indexOf('Grok video (xAI)') + 300));
};
