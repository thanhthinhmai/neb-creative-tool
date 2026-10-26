import type { ClipQc, ClipVersion } from './clipQcTypes';
import type { ClipPost } from './templateTypes';

/** Earlier clips kept per shot: a shot that took seven tries keeps them all to choose from. */
const CLIP_HISTORY_MAX = 12;

/** The shot's history with its current clip added (newest first), or as it was when it has none. */
export function withClipHistory(
  seg: {
    videoUrl: string | null;
    rawVideoUrl: string | null;
    post: ClipPost | null;
    qc: ClipQc | null;
    frameUrl: string | null;
    endFrameUrl: string | null;
    animationSubject: string | null;
    videoHistory: ClipVersion[] | null;
  },
  replacedBy: string,
): ClipVersion[] {
  const history = seg.videoHistory ?? [];
  if (!seg.videoUrl) return history;
  const now: ClipVersion = {
    videoUrl: seg.videoUrl,
    rawVideoUrl: seg.rawVideoUrl ?? null,
    post: seg.post ?? null,
    qc: seg.qc ?? null,
    frameUrl: seg.frameUrl,
    endFrameUrl: seg.endFrameUrl,
    motion: seg.animationSubject || null,
    at: new Date().toISOString(),
    replacedBy,
  };
  return [now, ...history.filter((v) => v.videoUrl !== seg.videoUrl)].slice(0, CLIP_HISTORY_MAX);
}
