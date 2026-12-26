/** A library product as step 2 of Create needs it: its page read by the server, its photos as files. */
export async function readLibraryProduct(id: string): Promise<{ name: string; facts: string; photos: File[] } | { error: string }> {
  const res = await fetch(`/api/products/${encodeURIComponent(id)}/read`, { method: 'POST' }).catch(() => null);
  const j = res ? await res.json().catch(() => null) : null;
  if (!res?.ok || !j) return { error: String(j?.error ?? 'The app did not answer.') };
  const photos = await Promise.all(
    (j.photos as string[]).map(async (url, i) => {
      const r = await fetch(url).catch(() => null);
      return r?.ok ? new File([await r.blob()], `photo-${i + 1}.jpg`, { type: 'image/jpeg' }) : null;
    }),
  );
  return { name: String(j.name), facts: String(j.facts), photos: photos.filter((p): p is File => p !== null) };
}
