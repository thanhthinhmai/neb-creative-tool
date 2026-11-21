// @ts-nocheck
export default async ({ page, shot, log }) => {
  await page.locator('main textarea').fill('Trim the last second off the video.');
  await page.getByRole('button', { name: 'Send' }).click();
  let last = '';
  for (let i = 0; i < 60; i++) {
    await page.waitForTimeout(3000);
    const t = await page.locator('main').innerText();
    const tail = t.slice(t.indexOf('Trim the last second off')).replace(/\s+/g, ' ').slice(0, 500);
    if (tail !== last) { log(new Date().toISOString().slice(11, 19), tail); last = tail; if (i === 1) await shot('ev-chat-streaming'); }
    if (i > 3 && /Send$/.test(t.trim()) && !/Thinking|Working/.test(tail)) break;
  }
  await shot('ev-chat');
  log('HEAD', (await page.locator('main').innerText()).slice(0, 400));
};
