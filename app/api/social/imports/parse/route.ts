import { NextResponse } from 'next/server';
import { currentBrand } from '@/lib/db/brand';
import { readForm } from '@/lib/api/fetchUrl';
import { linkProblem, matchModel, readImport, rowProblems } from '@/lib/social/importFile';
import { imageModelOptions, videoModelOptions } from '@/lib/providers/catalog';

const MAX_FILE = 5 * 1024 * 1024;

/**
 * Read an import file (CSV or .xlsx) and answer its rows with what is wrong in each —
 * nothing is saved or started (POST /api/social/imports does that).
 * multipart: file → { rows: [{ line, videoLink, productName, productLink, photoLinks, adKind, name, brief, facts, problems }], problems }
 */
export async function POST(req: Request) {
  if (!(await currentBrand())) return NextResponse.json({ error: 'No brand configured.' }, { status: 400 });
  const form = await readForm(req);
  const file = form?.get('file');
  if (!(file instanceof File) || !file.size) return NextResponse.json({ error: 'Choose a CSV or Excel (.xlsx) file.' }, { status: 400 });
  if (file.size > MAX_FILE) return NextResponse.json({ error: 'The file is over 5MB.' }, { status: 400 });
  try {
    const { rows, problems } = readImport(Buffer.from(await file.arrayBuffer()), file.name);
    // The model columns, matched against the pickers' own lists (and whether each is ready now).
    const [images, videos] = await Promise.all([imageModelOptions(), videoModelOptions()]);
    return NextResponse.json({
      rows: rows.map((r) => {
        const img = matchModel(r.imageModelText, images, 'image');
        const vid = matchModel(r.videoModelText, videos, 'video');
        return { ...r, imageModel: img.id, videoModel: vid.id, problems: [...rowProblems(r, linkProblem), ...[img.problem, vid.problem].filter((p): p is string => Boolean(p))] };
      }),
      problems,
    });
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : String(err) }, { status: 400 });
  }
}
