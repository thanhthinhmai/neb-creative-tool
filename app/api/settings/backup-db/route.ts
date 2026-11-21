import { createReadStream, statSync } from 'node:fs';
import { Readable } from 'node:stream';
import { NextResponse } from 'next/server';
import { requireUser } from '@/lib/auth/server';
import { workerRestartHint } from '@/lib/paths';
import {
  backupDb,
  dbBackupState,
  deleteDump,
  describeMethod,
  dumpDir,
  dumpMethod,
  dumpPath,
  keepUpload,
  listDumps,
  readDbBackupSettings,
  restoreDb,
  saveDbBackupSettings,
} from '@/lib/backup/db';

/**
 * Database backups (Settings › Backup). Owner only, signed-in browser only (an API token gets 403).
 *   GET                                  status, schedule, how dumps are made, the dumps here
 *   GET    ?download=<name>              that .dump file
 *   POST   { action: 'run' }             dump now (in the background; poll GET)
 *   POST   { action: 'settings', enabled?, hour?, keep?, copyDir? }
 *   POST   { action: 'restore', name, confirm: 'RESTORE' }   dump the database as it is, then put that dump back
 *   POST   multipart { file }            keep an uploaded .dump in the list (restore it afterwards)
 *   DELETE ?name=<name>
 */

export const maxDuration = 3600;

const fail = (error: string, status = 400) => NextResponse.json({ error }, { status });
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

function status() {
  const { method, error } = dumpMethod();
  return {
    method: describeMethod(method),
    available: Boolean(method),
    problem: error,
    dir: dumpDir(),
    settings: readDbBackupSettings(),
    state: dbBackupState(),
    dumps: listDumps(),
  };
}

export async function GET(req: Request) {
  const auth = await requireUser('owner', { browserOnly: true });
  if (auth.error) return auth.error;
  const name = new URL(req.url).searchParams.get('download');
  if (name === null) return NextResponse.json(status());
  let file: string;
  try {
    file = dumpPath(name);
  } catch {
    return fail('No such dump.', 404);
  }
  const body = Readable.toWeb(createReadStream(file)) as ReadableStream;
  return new Response(body, {
    headers: {
      'content-type': 'application/octet-stream',
      'content-length': String(statSync(file).size),
      'content-disposition': `attachment; filename="${name}"`,
      'cache-control': 'no-store',
    },
  });
}

export async function POST(req: Request) {
  const auth = await requireUser('owner', { browserOnly: true });
  if (auth.error) return auth.error;

  if ((req.headers.get('content-type') ?? '').startsWith('multipart/form-data')) {
    const form = await req.formData().catch(() => null);
    const file = form?.get('file');
    if (!(file instanceof File)) return fail('Choose a .dump file.');
    if (file.size > 2 * 1024 ** 3) return fail('The file is over 2GB.');
    try {
      const kept = keepUpload(Buffer.from(await file.arrayBuffer()));
      return NextResponse.json({ ok: true, kept, ...status() });
    } catch (e) {
      return fail(message(e));
    }
  }

  const body = await req.json().catch(() => ({}));
  switch (body?.action) {
    case 'run': {
      if (!dumpMethod().method) return fail(dumpMethod().error ?? 'pg_dump is not available.', 409);
      if (dbBackupState().running) return fail('A backup or restore is already running.', 409);
      // In the background: a big database can take minutes. The page polls GET.
      void backupDb('manual').catch(() => {});
      return NextResponse.json({ ok: true, started: true, ...status() }, { status: 202 });
    }
    case 'settings': {
      try {
        saveDbBackupSettings(body);
        return NextResponse.json({ ok: true, ...status() });
      } catch (e) {
        return fail(message(e));
      }
    }
    case 'restore': {
      if (body.confirm !== 'RESTORE') return fail('Type RESTORE to confirm: this replaces everything in the database.');
      try {
        dumpPath(String(body.name ?? ''));
      } catch {
        return fail('No such dump.', 404);
      }
      try {
        const { safety } = await restoreDb(String(body.name));
        return NextResponse.json({
          ok: true,
          safety: safety.name,
          note: `Restored ${body.name}. The database as it was is kept as ${safety.name}. The worker: ${workerRestartHint()}. If you are signed out, sign in again.`,
          ...status(),
        });
      } catch (e) {
        const m = message(e);
        return fail(/already running/.test(m) ? m : `Nothing was changed: ${m}`, /already running/.test(m) ? 409 : 500);
      }
    }
    default:
      return fail('Unknown action.');
  }
}

export async function DELETE(req: Request) {
  const auth = await requireUser('owner', { browserOnly: true });
  if (auth.error) return auth.error;
  const name = new URL(req.url).searchParams.get('name') ?? '';
  try {
    deleteDump(name);
  } catch {
    return fail('No such dump.', 404);
  }
  return NextResponse.json({ ok: true, ...status() });
}
