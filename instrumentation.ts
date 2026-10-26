/**
 * Runs once when the app server starts. Node only: the daily database backup
 * (lib/backup/db.ts) checks every 10 minutes whether today's dump is due.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    const { startDbBackupSchedule } = await import('./lib/backup/db');
    startDbBackupSchedule();
  }
}
