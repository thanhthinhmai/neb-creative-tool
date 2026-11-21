/**
 * Share links (/share/video/…, /share/static/…), on the server's and the page's side.
 * The server answers the share address it knows (lib/webhooks shareBaseUrl: Public URL,
 * APP_URL, the desktop's office-network address); without one the link is built on
 * the page's own address, which on the desktop app is 127.0.0.1 — only this computer.
 */

export const LOCAL_ONLY_NOTE = 'Only this computer can open this link — turn on staff access or set a Public URL.';

/** 127.0.0.1, localhost, [::1]: only the computer itself reaches it. */
export function isLoopback(url: string): boolean {
  try {
    const h = new URL(url).hostname.toLowerCase();
    return h === 'localhost' || h.endsWith('.localhost') || h === '[::1]' || /^127\./.test(h);
  } catch {
    return false;
  }
}

/** The link to hand out from a share answer ({ path, base }), and whether only this computer can open it. */
export function shareLinkOf(answer: { path: string; base?: string | null }, origin: string): { url: string; local: boolean } {
  const url = `${answer.base || origin}${answer.path}`;
  return { url, local: isLoopback(url) };
}
