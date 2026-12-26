import { ProductError, listProducts } from '../products/store';
import { isMock } from '../social/analyze';
import { startImport } from '../social/batch';
import { checkReference, validateVideoLink } from '../social/download';
import { isImageLink } from '../social/importFile';
import { toLibrary } from './store';

/**
 * Trends › Clone: this video remade for a product that sells, started at once with the default
 * settings (an import of one row, as a clone schedule makes). It stops at its frame review,
 * unless Autopilot approves its frames. The product joins the library when it is not there;
 * 422 when its page is not known (`link` gives it).
 */
export async function cloneForSale(brandId: string, ids: unknown, videoLink: unknown, link: unknown, userId: string | null): Promise<{ batchId: string }> {
  let video: string;
  try {
    video = validateVideoLink(typeof videoLink === 'string' ? videoLink : '');
  } catch (err) {
    throw new ProductError(400, err instanceof Error ? err.message : String(err));
  }
  // Said now, not on the batch page a minute later.
  if (!isMock())
    await checkReference(video, brandId).catch((err: Error) => {
      throw new ProductError(400, err.message);
    });
  const id = await toLibrary(brandId, ids, link, userId);
  const p = (await listProducts(brandId)).find((x) => x.id === id);
  if (!p) throw new ProductError(404, 'That product is not in the library.');
  const photo = isImageLink(p.link);
  return startImport({
    brandId,
    name: `Clone · ${p.productName || p.link}`.slice(0, 140),
    rows: [
      {
        videoLink: video,
        productName: p.productName,
        productLink: photo ? '' : p.link,
        photoLinks: photo ? [p.link] : [],
        adKind: 'social',
        name: '',
        brief: '',
        facts: p.facts ?? '',
        imageModel: null,
        videoModel: null,
        autoApprove: false,
      },
    ],
    options: { autoApprove: 'no' },
    createdBy: userId,
  });
}
