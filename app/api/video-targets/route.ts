import { NextResponse } from 'next/server';
import { currentBrand } from '@/lib/db/brand';
import { currentUser } from '@/lib/auth/server';
import type { SessionUser } from '@/lib/auth/session';
import { socialInBrand } from '@/lib/api/guard';
import { brandRun } from '@/lib/channels/store';
import { errorResponse, idList, readBody, targetFields } from '@/lib/channels/input';
import { projectVisible, runVisible, viewerOf } from '@/lib/channels/access';
import { duplicatesFor, setVideoTargets, tagMany, targetsOf } from '@/lib/channels/targets';

/**
 * Which of our channels a video is meant for (video_targets), with what posting
 * will need. Anyone signed in may tag, for the videos they can see.
 *
 *   GET  ?runId= | ?projectId=          the video's tags
 *   PUT  { runId | projectId, targets: [{ channelId, caption?, hashtags?, plannedAt? }] }
 *        sets its tags to exactly these (a published tag not listed is kept: `kept`)
 *   POST { runIds: [], add: [channelIds], remove: [channelIds], dryRun? }   tag / untag several videos
 *        (dryRun: only the duplicate warnings — videos already on another of our channels of that platform)
 */

type Of = { runId: string } | { projectId: string };

/** The video a request names, when it is the brand's and this person may see it. */
async function videoOf(brandId: string, runId: unknown, projectId: unknown, user: SessionUser | null): Promise<Of | null> {
  const viewer = viewerOf(user);
  if (typeof runId === 'string' && runId) {
    if (!(await brandRun(brandId, runId)) || !(await runVisible(viewer, runId))) return null;
    return { runId };
  }
  if (typeof projectId === 'string' && projectId) {
    const p = await socialInBrand(projectId);
    if (!p || !(await projectVisible(viewer, p.id))) return null;
    return p.runId ? { runId: p.runId } : { projectId: p.id };
  }
  return null;
}

export async function GET(req: Request) {
  const brand = await currentBrand();
  if (!brand) return NextResponse.json({ targets: [] });
  const sp = new URL(req.url).searchParams;
  const of = await videoOf(brand.id, sp.get('runId'), sp.get('projectId'), await currentUser());
  if (!of) return NextResponse.json({ error: 'Give runId or projectId of a video you can see.' }, { status: 404 });
  return NextResponse.json({ targets: await targetsOf(brand.id, of) });
}

export async function PUT(req: Request) {
  const brand = await currentBrand();
  if (!brand) return NextResponse.json({ error: 'No brand yet.' }, { status: 400 });
  const user = await currentUser();
  const body = await readBody(req);
  const of = await videoOf(brand.id, body.runId, body.projectId, user);
  if (!of) return NextResponse.json({ error: 'Give runId or projectId of a video you can see.' }, { status: 404 });
  if (!Array.isArray(body.targets)) return NextResponse.json({ error: 'targets must be a list of { channelId, caption?, hashtags?, plannedAt? }.' }, { status: 400 });
  try {
    const list = (body.targets as unknown[]).map((x) => {
      const t = (x && typeof x === 'object' ? x : {}) as Record<string, unknown>;
      return { channelId: String(t.channelId ?? ''), ...targetFields(t) };
    });
    const r = await setVideoTargets(brand.id, of, list, user?.id ?? null);
    return NextResponse.json({ ok: true, ...r });
  } catch (err) {
    return errorResponse(err);
  }
}

export async function POST(req: Request) {
  const brand = await currentBrand();
  if (!brand) return NextResponse.json({ error: 'No brand yet.' }, { status: 400 });
  const user = await currentUser();
  const body = await readBody(req);
  const runIds = idList(body.runIds).slice(0, 200);
  const add = idList(body.add);
  const remove = idList(body.remove);
  if (!runIds.length) return NextResponse.json({ error: 'Give runIds: the videos to tag.' }, { status: 400 });
  if (!add.length && !remove.length) return NextResponse.json({ error: 'Give channels to add or remove.' }, { status: 400 });
  const viewer = viewerOf(user);
  const ok: string[] = [];
  for (const id of runIds) if ((await brandRun(brand.id, id)) && (await runVisible(viewer, id))) ok.push(id);
  // Asked first: which would be on two of our channels of one platform (a warning, never a refusal). Nothing changes.
  if (body.dryRun === true) return NextResponse.json({ ok: true, videos: ok.length, duplicates: await duplicatesFor(brand.id, ok, add) });
  const r = await tagMany(brand.id, ok, add, remove, user?.id ?? null);
  return NextResponse.json({ ok: true, videos: ok.length, ...r });
}
