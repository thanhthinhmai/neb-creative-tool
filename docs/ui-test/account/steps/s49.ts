// @ts-nocheck
export default async ({ page, shot, log }) => {
  const m = page.locator('main');
  const btns = m.getByRole('button', { name: 'Restore', exact: true });
  // the one right after Cancel inside the accounts card: pick the visible one near "Made ..."
  const made = m.getByText(/^Made [0-9]/);
  const mb = await made.boundingBox();
  let target = null, best = 1e9;
  for (let i = 0; i < await btns.count(); i++) { const b = await btns.nth(i).boundingBox(); if (b && Math.abs(b.y - mb.y) < best) { best = Math.abs(b.y - mb.y); target = btns.nth(i); } }
  await target.click();
  await page.waitForTimeout(500);
  const d = page.locator('[role=dialog], [role=alertdialog]').last();
  log(await d.innerText());
  await d.getByRole('button', { name: 'Restore' }).click();
  await page.waitForTimeout(3000);
  await shot('restored');
  const t = await m.innerText();
  log(t.slice(t.indexOf('Accounts and settings'), t.length));
};
