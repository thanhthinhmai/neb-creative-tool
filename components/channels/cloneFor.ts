import { toast } from '@/components/ui';
import { send } from './shared';

/**
 * Where to clone a video for a product that sells: Create with the video and the product
 * filled in. The product is added to the library when it is not there; when its page is not
 * known, Create opens with the video alone.
 */
export async function cloneFor(videoUrl: string, itemIds: string[]): Promise<string> {
  const to = `/create?link=${encodeURIComponent(videoUrl)}`;
  const { ok, j } = await send('/api/sales/items', 'POST', { action: 'library', itemIds });
  if (ok) return `${to}&product=${j.productId}`;
  toast.error(`The product is not filled in: ${String(j.error ?? 'the app did not answer.')}`);
  return to;
}
