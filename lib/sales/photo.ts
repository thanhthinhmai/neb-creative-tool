/** A shop's photo about `px` wide, from the shops whose photo links can say so; else as it is. */
export function photoAt(url: string, px: number): string {
  try {
    const u = new URL(url);
    if (u.hostname === 'cdn.shopify.com' || u.pathname.startsWith('/cdn/shop/')) {
      u.searchParams.set('width', String(px));
      return u.href;
    }
    // ShopBase: …/products/200x200@name.jpeg
    if (u.hostname === 'img.thesitebase.net' && !u.pathname.includes('@')) return url.replace(/\/([^/?#]+)([?#].*)?$/, `/${px}x${px}@$1$2`);
  } catch {
    /* a photo kept here: /generated/… */
  }
  return url;
}
