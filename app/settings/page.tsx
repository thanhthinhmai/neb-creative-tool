import { SettingsPage } from '@/components/settings/SettingsPage';
import { SETTINGS_TABS, type SettingsTab } from '@/components/settings/tabs';

export const dynamic = 'force-dynamic';

/** How the accounts are run: proxies, pacing, notifications, activity, backup. */
export default async function Settings({ searchParams }: { searchParams: Promise<{ tab?: string }> }) {
  const { tab } = await searchParams;
  const initial = (SETTINGS_TABS.find((t) => t.id === tab)?.id ?? 'proxies') as SettingsTab;
  return <SettingsPage initialTab={initial} />;
}
