// @ts-nocheck
export default async ({ page, shot, log }) => {
  await page.goto('http://127.0.0.1:3211/vsl'); await page.waitForTimeout(3000);
  await page.locator('textarea').first().fill('Cold water all day. Grab yours.');
  await page.getByPlaceholder('Run name').fill('UI test cancel 2');
  await page.getByRole('button', { name: /Choose a style/ }).click(); await page.waitForTimeout(800);
  await page.getByRole('button', { name: /Choose a voice/ }).click(); await page.waitForTimeout(800);
  await page.getByRole('button', { name: /optional guidance/ }).click(); await page.waitForTimeout(800);
  await page.getByRole('button', { name: /Create VSL/ }).click();
  await page.getByRole('button', { name: /Review frames first/ }).waitFor({ timeout: 60000 });
  await page.getByRole('button', { name: /Review frames first/ }).click();
  await page.getByRole('button', { name: 'Stop run' }).waitFor({ timeout: 60000 });
  await page.getByText('Recording the voiceover').waitFor({ timeout: 60000 }).catch(() => log('no recording text'));
  await page.getByRole('button', { name: 'Stop run' }).click();
  await page.waitForTimeout(5000);
  await shot('x-cancelled');
  const t = await page.locator('main').innerText();
  log(page.url(), t.slice(t.indexOf('Run stopped'), t.indexOf('Run stopped') + 700).replace(/\n/g, ' | '));
};
