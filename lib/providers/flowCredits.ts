/**
 * Google Flow's own credit figures per generation — the one place they live.
 *
 * Flow and the other plan models are priced $0 on the price sheet
 * (lib/domain/priceSheet.ts): the plan is paid either way. What they do use up
 * is the plan's credits, and the auto-fix and the QC agent can spend those
 * without end (a 4 s Omni shot at the default limits: ~96 credits). Settings ›
 * QC & auto-fix › "Flow credits per run" caps that; these figures size each
 * generation for it. They are estimates, from Flow's model menu (the catalog's
 * details, lib/providers/catalog.ts FLOW_VIDEO_MODELS) and the Pro plan's
 * meter, checked 2026-11-17; keep the two in step when Flow changes a price.
 *
 * Pure: no imports, so it can be checked and used anywhere.
 */

/** Video models: credits per clip (Veo makes 8 s clips whatever is asked) or per second made (Omni: 4/6/8/10 s). */
export const FLOW_VIDEO_CREDITS: Record<string, { perClip: number } | { perSecond: number }> = {
  'Veo 3.1 - Lite': { perClip: 10 },
  'Veo 3.1 - Fast': { perClip: 20 },
  'Veo 3.1 - Quality': { perClip: 100 },
  'Omni 1.1 Flash': { perSecond: 12 / 8 },
  'Omni 1.2 Flash': { perSecond: 3 },
};

/** A Flow video model not in the table: sized like the default (Omni 1.2 Flash), never as free. */
const UNKNOWN_VIDEO = { perSecond: 3 };

/** Omni's clip lengths: a request is made at the next one up (lib/browser/flow.ts flowVideoLengths). */
const OMNI_LENGTHS = [4, 6, 8, 10];

/**
 * Flow's images (Nano Banana): counted as none — the app has no credit figure
 * for a frame (the clips are what drain the plan). Put one here once known.
 */
export const FLOW_IMAGE_CREDITS = 0;

/** Credits one Flow clip of this model takes, for a requested length in seconds. */
export function flowClipCredits(model: string, genLength: number): number {
  const price = FLOW_VIDEO_CREDITS[model] ?? UNKNOWN_VIDEO;
  if ('perClip' in price) return price.perClip;
  const seconds = OMNI_LENGTHS.find((l) => l >= genLength) ?? OMNI_LENGTHS[OMNI_LENGTHS.length - 1];
  return Math.round(price.perSecond * seconds);
}

/**
 * Credits a generation takes on Flow, from the video and image choices it is
 * made with — "flow:<model>" or "flow:<model>@<account>", already resolved
 * from the run's choice or the default in force; any other vendor takes none.
 */
export function flowGenerationCredits(args: { videoChoice: string | null; imageChoice: string | null; genLength: number; video: boolean; frames: number }): number {
  const flowModel = (choice: string | null) => {
    if (!choice?.startsWith('flow:')) return null;
    const model = choice.slice('flow:'.length);
    const at = model.lastIndexOf('@');
    return at > 0 ? model.slice(0, at) : model;
  };
  const video = args.video ? flowModel(args.videoChoice) : null;
  const image = flowModel(args.imageChoice) != null ? FLOW_IMAGE_CREDITS * args.frames : 0;
  return (video != null ? flowClipCredits(video, args.genLength) : 0) + image;
}
