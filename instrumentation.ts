/**
 * Runs once when the app server starts. Node only: the daily database backup
 * (lib/backup/db.ts) checks every 10 minutes whether today's dump is due;
 * the Claude · plan sign-ins are kept fresh (lib/claudeCode/fresh.ts); channels
 * are scanned daily (lib/channels/schedule.ts); schedules run at their times
 * (lib/schedules/engine.ts).
 */
export async function register() {
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    const { startDbBackupSchedule } = await import('./lib/backup/db');
    startDbBackupSchedule();
    // Claude · plan sign-ins refreshed while unused, so they do not lapse (lib/claudeCode/fresh.ts).
    const { startClaudeKeepAlive } = await import('./lib/claudeCode/fresh');
    startClaudeKeepAlive();
    // Channels (/channels) not scanned for a day are scanned, a few every half hour (lib/channels/schedule.ts).
    const { startChannelScanSchedule } = await import('./lib/channels/schedule');
    startChannelScanSchedule();
    // Schedules (/schedules): scans, batches and clones at set times (lib/schedules/engine.ts).
    const { startScheduleEngine } = await import('./lib/schedules/engine');
    startScheduleEngine();
    // Sales (/products?tab=sales): the connected Shopify store is read twice a day (lib/sales/schedule.ts).
    const { startSalesSchedule } = await import('./lib/sales/schedule');
    startSalesSchedule();
  }
}
