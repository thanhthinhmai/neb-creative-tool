import { NextResponse } from 'next/server';
import { videoModelOptions } from '@/lib/providers/catalog';

/** The video models a run's clips can be made with, for the wizard's picker (lib/providers/catalog.ts). */
export async function GET() {
  return NextResponse.json({ models: await videoModelOptions() });
}
