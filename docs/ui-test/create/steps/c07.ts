// @ts-nocheck
const P = 'http://127.0.0.1:3211/create?project=77afe22d-d00c-477b-8367-febeffcb5672';
async function estimate(page, log, label) {
  await page.goto(P); await page.waitForTimeout(3000);
  // jump to step 5
  for (let i = 0; i < 4; i++) { const t = await page.locator('main').innerText(); if (/Image model/.test(t)) break; const n = page.getByRole('button', { name: /^Next/ }); if (await n.count()) { await n.click(); await page.waitForTimeout(1500); } }
  const t = (await page.locator('main').innerText()).replace(/\s+/g, ' ');
  log(label, t.match(/Image model.{0,200}/)?.[0], '||', t.match(/Frames\s.{0,120}Total \S+/)?.[0]);
}
async function setDefault(page, label, value, log) {
  await page.goto('http://127.0.0.1:3211/settings?tab=general'); await page.waitForTimeout(2000);
  await page.locator(`main select[aria-label="${label}"]`).selectOption(value); await page.waitForTimeout(2000);
  log('toast', (await page.locator('[aria-live="polite"]').innerText()).replace(/\s+/g, ' '));
}
export default async ({ page, shot, log }) => {
  await estimate(page, log, 'BEFORE (openai img, fal video):');
  await setDefault(page, 'Images (default)', 'fal', log);
  await estimate(page, log, 'IMG=fal:'); await shot('C-est-fal-img');
  await setDefault(page, 'Video clips (default)', 'grokweb', log);
  await estimate(page, log, 'IMG=fal VIDEO=grokweb:'); await shot('C-est-grokweb');
  await setDefault(page, 'Video clips (default)', 'flow', log);
  await estimate(page, log, 'IMG=fal VIDEO=flow:');
  await setDefault(page, 'Video clips (default)', 'fal', log);
  await estimate(page, log, 'IMG=fal VIDEO=fal:'); await shot('C-est-final');
};
