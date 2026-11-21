// @ts-nocheck
export default async ({ page, shot, log }) => {
  await page.getByRole('button', { name: 'Remove Telegram' }).click();
  const d = page.locator('[role=dialog], [role=alertdialog]').last();
  log(await d.innerText());
  await d.getByRole('button', { name: 'Remove' }).click();
  await page.waitForTimeout(1200);
  await page.getByText("A video’s clips are made (editor open)").click();
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await page.waitForTimeout(1200);
  await page.reload(); await page.waitForTimeout(2500);
  log('send test enabled:', await page.getByRole('button', { name: 'Send test' }).isEnabled());
  log('clips-ready:', await page.getByLabel("A video’s clips are made (editor open)").isChecked());
  await shot('notify-cleared');
};
