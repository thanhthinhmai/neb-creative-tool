// @ts-nocheck
export default async ({ page, shot, log }) => {
  log('pages: ' + page.context().pages().map((p) => p.url()).join(' | '));
  await page.goto('http://127.0.0.1:3210/create');
  await page.waitForLoadState('networkidle');
  await page.getByText('UGC', { exact: true }).first().click();
  await page.getByText('A saved template').first().click();
  await page.waitForTimeout(1500);
  await page.getByText('Texas Longhorns 5 template').first().click();
  await page.getByRole('button', { name: /^Next/ }).click();
  await page.waitForTimeout(800);
  await page.getByPlaceholder('Custom Hockey Jersey').fill('UI test mug');
  const link = page.locator('input[placeholder*="https"], textarea[placeholder*="https"]').first();
  await link.fill('https://example.com/mug.png');
  await page.getByRole('button', { name: 'Add links' }).click().catch((e) => log('add: ' + e.message.slice(0, 80)));
  await page.waitForTimeout(500);
  await page.getByRole('button', { name: /^Next/ }).click();
  await page.waitForTimeout(1500);
  log('url ' + page.url());
  const txt = (await page.locator('main').innerText()).replace(/\s+/g, ' ');
  const i = txt.indexOf('Voice', 200);
  log('step4: ' + txt.slice(i, i + 700));
  await page.getByText('no AI voice').first().scrollIntoViewIfNeeded();
  await shot('w4-voice-default');
};
