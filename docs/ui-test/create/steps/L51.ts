// @ts-nocheck
import { snapper } from './_snap';
export default async ({ page, shot, log }) => {
  const s = snapper(page, shot);
  await page.goto('http://127.0.0.1:3211/edit-video'); await page.waitForTimeout(2000);
  await page.locator('input[type=file]').setInputFiles('C:/Users/APC/AppData/Local/Temp/ct-media/export1.mp4');
  await page.waitForTimeout(500);
  const name = page.getByPlaceholder(/Name/).or(page.getByLabel(/Name/)).first();
  await name.fill('UI lib delete test').catch(e => log('name fill', e.message));
  await page.getByRole('button', { name: /Upload and edit/ }).click();
  await page.waitForURL(/\/edit-video\/[0-9a-f-]{36}/, { timeout: 60000 }).catch(() => log('no nav'));
  for (let i = 0; i < 40; i++) { await page.waitForTimeout(3000); const t = await page.locator('main').innerText(); if (/Watch the video and sum up|failed|could not/i.test(t)) break; }
  await s('C-editvideo-new');
  log(page.url(), (await page.locator('main').innerText()).replace(/\s+/g, ' ').slice(0, 900));
};
