// @ts-nocheck
export default async ({ page, shot, log }) => {
  await page.goto('http://127.0.0.1:3211/settings?tab=notifications');
  await page.waitForTimeout(2000);
  await page.getByLabel('Telegram bot token').fill('123456:FAKE_uitest_token_not_real');
  await page.getByLabel('Telegram chat id').fill('1');
  await page.getByText("A video’s clips are made (editor open)").click();
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await page.waitForTimeout(1500);
  await shot('notify-saved');
  await page.reload(); await page.waitForTimeout(2500);
  log(await page.locator('main').innerText().then(t => t.slice(t.indexOf('Telegram'), t.indexOf('Telegram') + 200)));
  log('clips-ready checked:', await page.getByLabel("A video’s clips are made (editor open)").isChecked());
  await page.getByRole('button', { name: 'Send test' }).click();
  await page.waitForTimeout(6000);
  await shot('notify-test');
  log(await page.locator('body').innerText().then(t => t.slice(-500)));
};
