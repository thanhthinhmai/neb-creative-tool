// @ts-nocheck
export default async ({ page, shot, log }) => {
  await page.getByPlaceholder(/./).first(); 
  const name = page.locator('input').filter({ hasNot: page.locator('[type=file]') }).first();
  await page.getByLabel('Product name').fill('UI test mug').catch(async () => { await name.fill('UI test mug'); });
  const link = page.getByPlaceholder(/https/i).first();
  await link.fill('https://example.com/mug.png');
  await page.getByRole('button', { name: 'Add links' }).click().catch(() => {});
  await page.waitForTimeout(500);
  await page.getByRole('button', { name: /^Next/ }).click();
  await page.waitForTimeout(1500);
  const txt = (await page.locator('main').innerText()).replace(/\s+/g, ' ');
  log('step4: ' + txt.slice(txt.indexOf('Voice'), txt.indexOf('Voice') + 900));
  await page.getByText('None', { exact: true }).first().scrollIntoViewIfNeeded().catch(() => {});
  await shot('w3-voice-step');
};
