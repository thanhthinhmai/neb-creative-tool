import { currentBrand } from '@/lib/db/brand';
import { describeDbError } from '@/lib/db';
import { listProducts, type LibraryProduct } from '@/lib/products/store';
import { ProductsView } from '@/components/products/ProductsView';
import { Notice, PageHeader, PageShell } from '@/components/ui';

export const dynamic = 'force-dynamic';

/** /products: the product library (lib/products), picked in schedules and in Batch. */
export default async function ProductsPage({ searchParams }: { searchParams: Promise<{ q?: string }> }) {
  const { q } = await searchParams;
  let items: LibraryProduct[] = [];
  let dbError: string | null = null;
  try {
    const brand = await currentBrand();
    if (brand) items = await listProducts(brand.id);
  } catch (err) {
    dbError = describeDbError(err);
  }
  return (
    <PageShell width="wide">
      <PageHeader
        eyebrow="Library"
        title="Products"
        description="Each product once: its page (photos and facts are read from it), facts for the writer, and tags. Pick them in Schedules and Batch; a clone schedule clones a competitor’s video for the product whose tags are in its title."
      />
      {dbError && (
        <Notice tone="warn" className="mb-4">
          Database not reachable: {dbError}
        </Notice>
      )}
      <ProductsView items={items} q={q ?? ''} />
    </PageShell>
  );
}
