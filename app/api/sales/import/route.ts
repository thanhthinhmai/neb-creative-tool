import { importCsv } from '@/lib/sales/store';
import { withBrand } from '@/lib/sales/http';

/**
 * POST { shop, csv, dateOrder? }: a marketplace's sales file as text. The days it
 * covers are replaced, so importing it again changes nothing. Owner.
 */
export const POST = (req: Request) =>
  withBrand('owner', async (brandId) => {
    const b = ((await req.json().catch(() => null)) ?? {}) as { shop?: unknown; csv?: unknown; dateOrder?: unknown };
    return importCsv(brandId, String(b.shop ?? ''), String(b.csv ?? ''), b.dateOrder === 'mdy' || b.dateOrder === 'dmy' ? b.dateOrder : 'auto');
  });
