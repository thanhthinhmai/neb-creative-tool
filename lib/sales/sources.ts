/**
 * Where a buyer came from, by the link they landed on or the visit kept of them (pure; scripts/check-sales.ts), and the
 * product links that make it known for our videos: tagged with the site they are posted on and
 * the video's run.
 */

export const SOURCE_LABEL = {
  tiktok: 'TikTok',
  youtube: 'YouTube',
  instagram: 'Instagram',
  facebook: 'Facebook',
  threads: 'Threads',
  pinterest: 'Pinterest',
  reddit: 'Reddit',
  snapchat: 'Snapchat',
  x: 'X',
  google: 'Google',
  google_ads: 'Google Ads',
  bing: 'Bing',
  bing_ads: 'Bing Ads',
  yahoo: 'Yahoo',
  duckduckgo: 'DuckDuckGo',
  search: 'Other search',
  ai: 'AI chat',
  email: 'Email',
  sms: 'SMS',
  direct: 'Direct',
  other: 'Other sites',
  unknown: 'Not known',
} as const;
export type SalesSource = keyof typeof SOURCE_LABEL;
export const sourceLabel = (s: string) => SOURCE_LABEL[s as SalesSource] ?? s;
/** Where a video is posted. */
export const POSTED_ON = ['tiktok', 'youtube', 'instagram', 'facebook'] as const;

/** The first that fits: Gemini and Gmail come before Google. */
const NAMED: [RegExp, SalesSource][] = [
  [/tiktok|^tt$/, 'tiktok'],
  [/youtu|^yt$/, 'youtube'],
  [/instagram|^ig$/, 'instagram'],
  [/threads/, 'threads'],
  [/facebook|^fb$|^meta$|messenger/, 'facebook'],
  [/pinterest|^pin$/, 'pinterest'],
  [/reddit/, 'reddit'],
  [/snapchat|^snap$/, 'snapchat'],
  [/twitter|^x(\.com)?$|^t\.co$/, 'x'],
  [/chatgpt|openai|perplexity|gemini|copilot|claude/, 'ai'],
  [/sms|attentive|postscript/, 'sms'],
  [/mail|klaviyo|ses$|newsletter|outlook/, 'email'],
  [/google|adwords/, 'google'],
  [/(^|\.)bing\b|(^|\.)msn\b/, 'bing'],
  [/yahoo/, 'yahoo'],
  [/duckduckgo|^ddg$/, 'duckduckgo'],
  [/ecosia|yandex|baidu|startpage|qwant|(^|\.)aol\b|(^|\.)search\./, 'search'],
  [/^\(?direct\)?$/, 'direct'],
];
/** The ids sites add to a link themselves. */
const CLICKS: [string, SalesSource][] = [
  ['ttclid', 'tiktok'],
  ['gclid', 'google_ads'],
  ['gbraid', 'google_ads'],
  ['wbraid', 'google_ads'],
  ['msclkid', 'bing_ads'],
  ['srsltid', 'google'],
  ['fbclid', 'facebook'],
  ['epik', 'pinterest'],
  ['rdt_cid', 'reddit'],
  ['sccid', 'snapchat'],
  ['twclid', 'x'],
];

const word = (x: unknown) => {
  const s = String(x ?? '').trim().toLowerCase();
  return /^(n\/a|none|null|undefined|\(none\)|\(?not[ _]set\)?|-)$/.test(s) ? '' : s;
};

/** A source by the name it is given ("fb", "Bing", "chatgpt.com"); null = no name. An ad on a search page is told from a plain result by its medium. */
function named(name: unknown, medium: unknown): SalesSource | null {
  const s = word(name);
  if (!s) return null;
  const source = NAMED.find(([re]) => re.test(s))?.[1] ?? 'other';
  if ((source === 'google' || source === 'bing') && (/adwords/.test(s) || /cpc|ppc|paid|shopping/.test(word(medium)))) return `${source}_ads`;
  return source;
}

const isTag = (x: unknown) => /^v-[0-9a-f]{16}$/.test(word(x));

/** The tag of a run's video in a link. */
export const videoTag = (runId: string) => `v-${runId.replace(/-/g, '').slice(0, 16).toLowerCase()}`;

/** The source and the video a landing link tells; null = it is no link. */
export function sourceOf(link: unknown): { source: SalesSource; video: string } | null {
  let q: URLSearchParams;
  try {
    q = new URL(String(link)).searchParams;
  } catch {
    return null;
  }
  const keys = new Set([...q.keys()].map((k) => k.toLowerCase()));
  const tag = [q.get('utm_content'), q.get('utm_campaign')].find(isTag);
  return { source: named(q.get('utm_source'), q.get('utm_medium')) ?? CLICKS.find(([k]) => keys.has(k))?.[1] ?? 'unknown', video: tag ? word(tag) : '' };
}

/** The same from an order's visit as a system keeps it: its utm values, the site it came from and the channel. */
export function sourceOfVisit(v: { utmSource?: unknown; utmMedium?: unknown; utmCampaign?: unknown; referrer?: unknown; channel?: unknown }): { source: SalesSource; video: string } {
  const said = named(v.utmSource, v.utmMedium);
  const from = named(v.referrer, v.utmMedium);
  const source = said && said !== 'direct' ? said : (from ?? said ?? named(v.channel, '') ?? 'unknown');
  return { source, video: isTag(v.utmCampaign) ? word(v.utmCampaign) : '' };
}

/** "ref=anna&team=2" typed in Settings, cleaned; throws with a message for the person. */
export function cleanLinkExtra(x: unknown): string {
  const s = String(x ?? '').trim().replace(/^[?&]+/, '');
  if (!s) return '';
  const q = [...new URLSearchParams(s)];
  if (s.length > 200 || !q.length || q.some(([k, v]) => !/^[\w.-]+$/.test(k) || !v)) throw new Error('Type it as in a link: name=value, like ref=anna.');
  if (q.some(([k]) => /^utm_/i.test(k))) throw new Error('The utm_… parts are added by the app.');
  return new URLSearchParams(q).toString();
}

/** A product's page as it is posted with a video. */
export function postLink(page: string, on: (typeof POSTED_ON)[number], runId: string, extra = ''): string {
  const u = new URL(page);
  for (const [k, v] of new URLSearchParams(extra)) u.searchParams.set(k, v);
  u.searchParams.set('utm_source', on);
  u.searchParams.set('utm_medium', 'video');
  // In both: some systems keep only the campaign of a visit.
  u.searchParams.set('utm_campaign', videoTag(runId));
  u.searchParams.set('utm_content', videoTag(runId));
  return u.toString();
}
