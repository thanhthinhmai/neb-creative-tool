// @ts-nocheck
export default async ({ page, shot, log }) => {
  const dlg = () => page.locator('[role=dialog]').last();
  await dlg().getByText('Gemini API (Veo)').first().click();
  await page.waitForTimeout(800);
  await shot('gemini-form');
  log('form: ' + (await dlg().innerText()).replace(/\s+/g, ' ').slice(0, 700));
  await dlg().getByLabel('API key').fill('AIzaSyFAKE-uitest-not-a-key-000000000');
  await dlg().getByRole('button', { name: 'Test and add' }).click();
  await page.waitForTimeout(6000);
  log('after test: ' + (await dlg().innerText()).replace(/\s+/g, ' ').slice(-300));
  await shot('gemini-refused');
};
