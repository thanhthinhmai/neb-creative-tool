import path from 'node:path';
import { readJson, writeJson } from '../accounts/jsonFile';
import { profileDir } from '../browser/chrome';
import type { ShopifySettings } from './shopify';
import type { OwnSettings } from './ownSystem';

/** The places sales are read from, in one sealed file (SECRET_FILE in lib/accounts/vault.ts). */
interface SalesSettings {
  shopify?: ShopifySettings | null;
  own?: OwnSettings | null;
}

const file = () => path.join(path.dirname(profileDir('flow')), 'sales-settings.json');

export const readSales = () => readJson<SalesSettings>(file(), () => ({}));
/** Change one, leaving the other as it is on disk now. */
export const writeSales = (change: SalesSettings) => writeJson(file(), { ...readSales(), ...change }, 0o600);
