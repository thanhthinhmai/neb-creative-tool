import { NextResponse } from 'next/server';
import { exportBackup, inspectBackup, listSnapshots, restoreBackup, restoreSnapshot, snapshotDaily } from '@/lib/accounts/backup';

/**
 * Backups of the Accounts page set-up (lib/accounts/backup.ts).
 *
 *   GET                                         the copies on this computer (daily, and before each restore)
 *   POST { action: 'export', password }         the encrypted backup file, as a download
 *   POST { action: 'inspect', file, password }  what an encrypted backup holds (changes nothing)
 *   POST { action: 'restore', file, password }  put it back (what is there now is kept as a copy first)
 *   POST { action: 'restore-copy', name }       put a copy on this computer back
 *
 * Nothing here ever returns a key, token or proxy password: only counts and file names.
 */

const fail = (err: unknown) => NextResponse.json({ error: err instanceof Error ? err.message : String(err) }, { status: 400 });

export async function GET() {
  snapshotDaily();
  return NextResponse.json({ copies: listSnapshots() });
}

export async function POST(req: Request) {
  const body = await req.json().catch(() => ({}));
  const password = typeof body?.password === 'string' ? body.password : '';
  try {
    if (body?.action === 'export') {
      const { text } = exportBackup(password);
      const date = new Date().toISOString().slice(0, 10);
      return new NextResponse(text, {
        headers: {
          'content-type': 'application/octet-stream',
          'content-disposition': `attachment; filename="creative-tool-accounts-${date}.ctbackup"`,
          'cache-control': 'no-store',
        },
      });
    }
    if (body?.action === 'inspect') return NextResponse.json({ summary: inspectBackup(String(body.file ?? ''), password) });
    if (body?.action === 'restore') return NextResponse.json({ restored: restoreBackup(String(body.file ?? ''), password), copies: listSnapshots() });
    if (body?.action === 'restore-copy') return NextResponse.json({ restored: restoreSnapshot(String(body.name ?? '')), copies: listSnapshots() });
    return fail('unknown action');
  } catch (err) {
    return fail(err);
  }
}
