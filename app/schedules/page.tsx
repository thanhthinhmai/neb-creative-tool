import { currentBrand } from '@/lib/db/brand';
import { describeDbError } from '@/lib/db';
import { currentUser } from '@/lib/auth/server';
import { hasScanSchedule, listSchedules, scheduleChoices } from '@/lib/schedules/store';
import { openProposals } from '@/lib/schedules/proposals';
import { readScheduleSettings } from '@/lib/schedules/limits';
import { SchedulesView, type ProposalItem, type ScheduleChoices, type ScheduleItem } from '@/components/schedules/SchedulesView';
import { Notice, PageHeader, PageShell } from '@/components/ui';

export const dynamic = 'force-dynamic';

/**
 * /schedules: jobs that run by themselves at set times (lib/schedules) — scan
 * channels, make a batch from a template, clone competitors' new outliers.
 * Everyone sees them; the owner adds, changes and runs them.
 */
export default async function SchedulesPage() {
  const user = await currentUser();
  let items: ScheduleItem[] = [];
  let choices: ScheduleChoices = { templates: [], channels: [], library: [], tz: 'UTC' };
  let builtInScan = true;
  let proposals: ProposalItem[] = [];
  let dbError: string | null = null;
  try {
    const brand = await currentBrand();
    if (brand) {
      items = (await listSchedules(brand.id)) as ScheduleItem[];
      choices = await scheduleChoices(brand.id);
      builtInScan = !(await hasScanSchedule(brand.id));
      proposals = await openProposals(brand.id);
    }
  } catch (err) {
    dbError = describeDbError(err);
  }
  return (
    <PageShell width="wide">
      <PageHeader
        eyebrow="Library"
        title="Schedules"
        description="Jobs that run by themselves: when channels are scanned, when a batch of videos is made from a template, when competitors' new outliers are cloned. Every video made stops at its frame review for you, unless Autopilot approves frames that pass QC."
      />
      {dbError && (
        <Notice tone="warn" className="mb-4">
          Database not reachable: {dbError}
        </Notice>
      )}
      <SchedulesView items={items} choices={choices} builtInScan={builtInScan} proposals={proposals} maxPerDay={readScheduleSettings().maxPerDay} canEdit={user?.role === 'owner'} />
    </PageShell>
  );
}
