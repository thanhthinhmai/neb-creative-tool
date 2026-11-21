// @ts-nocheck
// A: upload a clip on Edit video (as uitest), wait for it to be ready.
const M = 'C:/Users/APC/AppData/Local/Temp/ct-media/';
export default async ({ page, shot, log }) => {
  await page.goto('http://127.0.0.1:3210/edit-video'); await page.waitForTimeout(2500);
  await page.locator('main input[type=file]').setInputFiles(M + 'clip6.mp4');
  await page.getByPlaceholder(/Ginzan/).fill('UI test decide edit');
  await page.getByRole('button', { name: 'Upload and edit' }).click();
  let last = '';
  for (let i = 0; i < 40; i++) {
    await page.waitForTimeout(3000);
    const t = (await page.locator('main').innerText()).slice(0, 600).replace(/\n/g, ' | ');
    if (t !== last) { log(new Date().toISOString().slice(11, 19), page.url(), t.slice(0, 200)); last = t; }
    if (/Render final/.test(t) && !/Cutting|Writing|Uploading|analys/i.test(t)) break;
  }
  await shot('ev-project');
};
