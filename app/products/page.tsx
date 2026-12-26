import { currentBrand } from '@/lib/db/brand';
import { describeDbError } from '@/lib/db';
import { currentUser } from '@/lib/auth/server';
import { listProducts, type LibraryProduct } from '@/lib/products/store';
import { salesView, type SalesView as Sales } from '@/lib/sales/store';
import { suggestedRows } from '@/lib/sales/trends';
import { ProductsView } from '@/components/products/ProductsView';
import { SalesView } from '@/components/products/SalesView';
import { Notice, PageHeader, PageShell, PageTabs } from '@/components/ui';

export const dynamic = 'force-dynamic';

/**
 * /products: the product library (lib/products), picked in schedules and in Batch;
 * ?tab=sales: what sells and which products to make videos for (lib/sales).
 */
export default async function ProductsPage({ searchParams }: { searchParams: Promise<{ q?: string; tab?: string }> }) {
  const sp = await searchParams;
  const tab = sp.tab === 'sales' ? 'sales' : 'library';
  const owner = (await currentUser())?.role === 'owner';
  let items: LibraryProduct[] = [];
  let sales: Sales = { connected: false, ownError: null, left: 0, sources: [], sourcesReading: false, shops: [], rows: [] };
  let dbError: string | null = null;
  try {
    const brand = await currentBrand();
    if (brand) {
      items = await listProducts(brand.id);
      if (tab === 'sales') sales = await salesView(brand.id, owner);
    }
  } catch (err) {
    dbError = describeDbError(err);
  }
  return (
    <PageShell width="wide">
      <PageHeader
        eyebrow="Library"
        title="Products"
        description={
          tab === 'sales'
            ? 'What your shops sold in the last 7 days against a usual week, and which products deserve a video now.'
            : 'Each product once: its page (photos and facts are read from it), facts for the writer, and tags. Pick them in Schedules and Batch; a clone schedule clones a competitor’s video for the product whose tags are in its title.'
        }
      />
      {dbError && (
        <Notice tone="warn" className="mb-4">
          Database not reachable: {dbError}
        </Notice>
      )}
      <PageTabs
        className="mb-5"
        value={tab}
        tabs={[
          { id: 'library', label: 'Library', count: items.length, href: '/products' },
          { id: 'sales', label: 'Best sellers', href: '/products?tab=sales' },
        ]}
      />
      {tab === 'sales' ? <SalesView view={sales} first={suggestedRows(sales.rows)} owner={owner} library={items.map((p) => ({ id: p.id, name: p.productName || p.link }))} /> : <ProductsView items={items} q={sp.q ?? ''} />}
    </PageShell>
  );
}
