// @ts-nocheck
import { snapper } from './_snap';
export default async ({ page, shot, log }) => {
  const s = snapper(page, shot);
  const draft = page.locator('li, div').filter({ has: page.getByText('UI Test UGC Captions clone', { exact: true }) }).filter({ has: page.getByRole('button', { name: /More|⋯/ }) }).last();
  await draft.getByRole('button', { name: /More|⋯/ }).last().click();
  log('DRAFT MENU:', await page.getByRole('menu').innerText());
  await page.keyboard.press('Escape');
  const card = page.locator('div').filter({ has: page.getByText('UI test edit clip', { exact: true }) }).filter({ has: page.getByRole('button', { name: 'More' }) }).last();
  await card.getByRole('button', { name: 'More' }).click();
  log('EDIT MENU:', await page.getByRole('menu').innerText());
  await page.keyboard.press('Escape');
  log('open editor href', await card.getByRole('link', { name: /Open editor/ }).getAttribute('href').catch(() => 'n/a'));
};
