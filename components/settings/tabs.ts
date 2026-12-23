/** The Settings page's tabs, shared by the page (server) and its client component. */
export const SETTINGS_TABS = [
  { id: 'general', label: 'General', about: 'Which services generate by default — images, video, voice, the planner.' },
  { id: 'proxies', label: 'Proxies', about: 'The proxies accounts go out through, their IP, and giving each account its own.' },
  { id: 'pacing', label: 'Pacing', about: 'How many clips and remakes run at once, how fast each kind of account takes jobs, and the slow start of new accounts.' },
  { id: 'usage', label: 'Usage', about: 'Jobs and credits per account, day by day.' },
  { id: 'qc', label: 'QC & auto-fix', about: 'Whether the worker makes red frames and clips again until QC passes, and its limits.' },
  { id: 'worker', label: 'Worker', about: 'Whether the worker runs, what it is doing, and what waits.' },
  { id: 'notifications', label: 'Notifications', about: 'Telegram or a webhook when an account needs you.' },
  { id: 'activity', label: 'Activity', about: 'What happened to every account.' },
  { id: 'users', label: 'Users', about: 'Who can sign in to this app, and their passwords.' },
  { id: 'tokens', label: 'API tokens', about: 'Tokens that let a script or an AI agent use this app through its API.' },
  { id: 'webhooks', label: 'Webhooks', about: 'Signed events to an agent or a system when work finishes: frames to review, a video exported, a failure.' },
  { id: 'meta', label: 'Meta app', about: 'The Meta app our Instagram and Facebook channels connect through: its App ID and App Secret.' },
  { id: 'scrapecreators', label: 'ScrapeCreators', about: 'The ScrapeCreators API key that reads public Instagram and Facebook profiles we do not manage, views included.' },
  { id: 'sales', label: 'Sales', about: 'Where orders are read from (your own order system, Shopify), to say which products to make videos for.' },
  { id: 'backup', label: 'Backup', about: 'Download, restore, and the daily copies on this computer.' },
  // Only where this install issues desktop license keys (LICENSE_SIGNING_KEY).
  { id: 'licenses', label: 'Licenses', about: 'Keys for the desktop app, one per person, and revoking them.' },
] as const;

export type SettingsTab = (typeof SETTINGS_TABS)[number]['id'];
