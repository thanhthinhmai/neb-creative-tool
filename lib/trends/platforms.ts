/** Where Trends keywords are searched: safe in the browser (no server imports). */
export const TREND_PLATFORMS = ['tiktok', 'instagram', 'youtube'] as const;
export type TrendPlatform = (typeof TREND_PLATFORMS)[number];
export const TREND_PLATFORM_LABEL: Record<TrendPlatform, string> = {
  tiktok: 'TikTok',
  instagram: 'Instagram',
  youtube: 'YouTube',
};
