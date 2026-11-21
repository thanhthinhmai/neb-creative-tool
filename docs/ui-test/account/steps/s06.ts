// @ts-nocheck
export default async ({ page, shot, log }) => {
  const reqs: string[] = [];
  page.on('request', (r) => reqs.push(r.method() + ' ' + r.url()));
  await page.reload();
  await page.waitForTimeout(4000);
  log('requests on login:', reqs);
  log(await page.locator('body').innerText());
  const inputs = page.locator('input');
  await inputs.nth(0).fill('uitest');
  await inputs.nth(1).fill('uitest-pass-123'); // old pw, now wrong
  await page.getByRole('button', { name: /sign in/i }).click();
  await page.waitForTimeout(1500);
  await shot('wrong-password');
  log(await page.locator('form').innerText());
  await inputs.nth(0).fill('nosuchuser');
  await inputs.nth(1).fill('whatever-123');
  await page.getByRole('button', { name: /sign in/i }).click();
  await page.waitForTimeout(1500);
  log('unknown user:', await page.locator('form').innerText());
  await inputs.nth(0).fill('uitest');
  await inputs.nth(1).fill('uitest-pass-456');
  await page.getByRole('button', { name: /sign in/i }).click();
  await page.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 15000 });
  await page.waitForTimeout(2500);
  await shot('signed-in');
  log(page.url());
};
