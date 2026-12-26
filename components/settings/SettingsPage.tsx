'use client';

import { useState } from 'react';
import Link from 'next/link';
import { PageHeader, PageShell, PageTabs } from '@/components/ui';
import { ProxiesSection } from '../accounts/Proxies';
import { AtOnceSection, PacingSection } from '../accounts/Pacing';
import { NotifySection } from '../accounts/Notify';
import { BackupSection } from '../accounts/Backup';
import { ActivitySection } from './Activity';
import { GeneralSection } from './General';
import { WorkerSection } from './Worker';
import { UsageSection } from './Usage';
import { UsersSection } from './Users';
import { ApiTokensSection } from './ApiTokens';
import { AutoFixSection } from './AutoFix';
import { WebhooksSection } from './Webhooks';
import { LicensesSection } from './Licenses';
import { MetaAppSection } from './MetaApp';
import { ScrapeCreatorsSection } from './ScrapeCreators';
import { SalesSection } from './Sales';
import { SETTINGS_TABS, type SettingsTab } from './tabs';

/**
 * The rules the accounts run by — proxies, pacing, notifications, activity,
 * backup — apart from the accounts themselves (the Account page). Each tab has
 * its own address (/settings?tab=proxies) so banners and cards can link to it.
 */
export function SettingsPage({ initialTab, licenses = false }: { initialTab: SettingsTab; licenses?: boolean }) {
  const [tab, setTab] = useState<SettingsTab>(initialTab);

  function pick(id: SettingsTab) {
    setTab(id);
    window.history.replaceState(null, '', `/settings?tab=${id}`);
  }

  return (
    <PageShell width="narrow">
      <PageHeader
        eyebrow="Owner"
        title="Settings"
        description={
          <>
            How the accounts and the app are run. The accounts themselves are on the{' '}
            <Link href="/accounts" className="text-ink-2 underline underline-offset-2 hover:text-ink">
              Accounts
            </Link>{' '}
            page.
          </>
        }
      />
      <PageTabs className="mb-6" tabs={SETTINGS_TABS.filter((t) => licenses || t.id !== 'licenses').map((t) => ({ id: t.id, label: t.label }))} value={tab} onChange={pick} />

      {tab === 'general' && <GeneralSection />}
      {tab === 'proxies' && <ProxiesSection />}
      {tab === 'pacing' && (
        <div className="flex flex-col gap-6">
          <AtOnceSection />
          <PacingSection />
        </div>
      )}
      {tab === 'usage' && <UsageSection />}
      {tab === 'qc' && <AutoFixSection />}
      {tab === 'worker' && <WorkerSection />}
      {tab === 'notifications' && <NotifySection />}
      {tab === 'activity' && <ActivitySection />}
      {tab === 'users' && <UsersSection />}
      {tab === 'tokens' && <ApiTokensSection />}
      {tab === 'webhooks' && <WebhooksSection />}
      {tab === 'meta' && <MetaAppSection />}
      {tab === 'scrapecreators' && <ScrapeCreatorsSection />}
      {tab === 'sales' && <SalesSection />}
      {tab === 'backup' && <BackupSection />}
      {tab === 'licenses' && licenses && <LicensesSection />}
    </PageShell>
  );
}
