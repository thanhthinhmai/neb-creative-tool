// @ts-nocheck
export default async ({ page, shot, log }) => {
  await page.goto('http://127.0.0.1:3210/create');
  await page.waitForTimeout(3000);
  log('summary: ' + (await page.locator('aside').last().innerText()).replace(/\n+/g, ' | '));
  log('hint: ' + (await page.locator('main').innerText()).match(/Paste a link or upload[^\n]*/)?.[0]);
  await page.getByPlaceholder('Paste a link…').fill('hello world');
  await page.waitForTimeout(400);
  log('bad: ' + (await page.locator('main').innerText()).match(/That is not a link[^\n]*/)?.[0]);
  await shot('bad-link');
  await page.getByPlaceholder('Paste a link…').fill('https://www.tiktok.com/@x/video/1');
  await page.waitForTimeout(300);
  log('next enabled: ' + (await page.getByRole('button', { name: 'Next →' }).isEnabled()));
};
