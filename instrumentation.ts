/**
 * Runs once when the app server starts. Node only: the daily database backup
 * (lib/backup/db.ts) checks every 10 minutes whether today's dump is due;
 * the Claude · plan sign-ins are kept fresh (lib/claudeCode/fresh.ts).
 */
export async function register() {
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    const { startDbBackupSchedule } = await import('./lib/backup/db');
    startDbBackupSchedule();
    // Claude · plan sign-ins refreshed while unused, so they do not lapse (lib/claudeCode/fresh.ts).
    const { startClaudeKeepAlive } = await import('./lib/claudeCode/fresh');
    startClaudeKeepAlive();
  }
}
