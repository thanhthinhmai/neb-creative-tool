'use client';

import { useEffect, useRef } from 'react';
import { useSearchParams } from 'next/navigation';

/**
 * "Remake for another product" (/create?remake=<videoId>), read by the
 * creator: fills in what the original video was made with — kind, format,
 * reference video, voice, words on screen — and leaves the product to choose.
 * The reference goes in as its original link when it came from one, else as
 * the file itself (the server keeps one copy of the same file).
 *
 * Used in components/create/CreateWizard.tsx with the wizard's own setters.
 */
export function useRemakePrefill(set: {
  pickKind: (k: 'social' | 'ugc' | 'vsl') => void;
  setAspect: (a: string) => void;
  setLink: (l: string) => void;
  setVideoFile: (f: File | null) => void;
  setVoiceId: (v: string) => void;
  setTextMode: (t: 'onscreen' | 'captions' | 'none') => void;
  setTalent?: (t: string) => void;
  setStep?: (s: number) => void;
}) {
  const params = useSearchParams();
  const remake = params.get('remake');
  const done = useRef<string | null>(null);
  const setters = useRef(set);
  useEffect(() => {
    setters.current = set;
  });

  useEffect(() => {
    if (!remake || done.current === remake) return;
    done.current = remake;
    void (async () => {
      const res = await fetch(`/api/videos/${remake}/remake`).catch(() => null);
      if (!res?.ok) return;
      const r = (await res.json()) as {
        adKind: 'social' | 'ugc' | 'vsl';
        aspectRatio: string;
        referenceVideoUrl: string;
        sourceUrl: string | null;
        voiceId: string | null;
        textMode: 'onscreen' | 'captions' | 'none';
        talent: string | null;
      };
      const s = setters.current;
      s.pickKind(r.adKind); // resets voice and text to the kind's defaults — the video's own come after
      s.setAspect(r.aspectRatio);
      if (r.voiceId) s.setVoiceId(r.voiceId);
      s.setTextMode(r.textMode);
      if (r.talent) s.setTalent?.(r.talent);
      if (r.sourceUrl) s.setLink(r.sourceUrl);
      else {
        const file = await fetch(r.referenceVideoUrl)
          .then((x) => (x.ok ? x.blob() : null))
          .catch(() => null);
        if (file) s.setVideoFile(new File([file], 'reference.mp4', { type: file.type || 'video/mp4' }));
      }
      s.setStep?.(2);
    })();
  }, [remake]);

  return remake;
}
