import { NextResponse } from 'next/server';
import { imageModelOptions } from '@/lib/providers/catalog';

/** The image models a run can be drawn with, for the wizard's picker (lib/providers/catalog.ts). */
export async function GET() {
  return NextResponse.json({ models: await imageModelOptions() });
}
