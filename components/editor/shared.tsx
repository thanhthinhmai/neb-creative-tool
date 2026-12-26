'use client';

import type { CSSProperties } from 'react';
import { CAP_HEIGHT_PER_EM, displayText, GLOW_TITLE_TIGHTEN, glowTitleScale, overlayPlacement, type CaptionStyle, type OverlayStyle } from '@/lib/domain/captions';
import type { PriceSheet } from '@/lib/domain/pricing';
import type { ClipQc, ClipVersion, FrameQc } from '@/lib/social/clipQcTypes';
import type { ClipPost } from '@/lib/social/templateTypes';
import type { ShotCost } from '@/lib/queue/shotCosts';

export interface EditorSegment {
  id: string;
  index: number;
  key: string;
  role: string;
  shotType: string;
  startS: number;
  endS: number;
  text: string;
  styleId: string;
  characterKey: string | null;
  continuityRef: string | null;
  productInShot: boolean;
  genLength: number;
  frameSubject: string;
  animationSubject: string;
  framePrompt: string;
  animationPrompt: string;
  state: string;
  frameUrl: string | null;
  endFrameUrl: string | null;
  videoUrl: string | null;
  qualityFlags: string[];
  /** The automatic clip check (lib/social/clipQc.ts). */
  qc?: ClipQc | null;
  rawVideoUrl?: string | null;
  videoHistory?: ClipVersion[] | null;
  post?: ClipPost | null;
  generatedSeconds?: number | null;
  /** The automatic frame check. */
  frameQc?: FrameQc | null;
  attempts: number;
  /** Social: on-screen text for this shot. */
  overlayText: string | null;
  /** Social: a copied reference shot (priced at the dearer edit model), and whether its end frame is redrawn too. */
  sceneUrl?: string | null;
  fitToShot?: boolean;
  needsEndFrame?: boolean;
  /** Where and how big, copied from the reference shot. Null = bottom, medium. */
  overlayStyle?: OverlayStyle | null;
  error: string | null;
}

export interface ClipAsset {
  id: string;
  label: string;
  genLength: number;
  frameUrl: string | null;
  videoUrl: string | null;
  state: string;
  error: string | null;
}

export interface EditorData {
  /** Vendor prices × markup, built on the server. See lib/domain/priceSheet.ts. */
  prices: PriceSheet;
  /** A Social clone or a script ad, and where "back" goes. */
  home?: { kind: 'social' | 'vsl'; href: string };
  /** Per shot: what it has cost and whether it keeps failing the same way (lib/queue/shotCosts.ts). */
  costs?: Record<string, ShotCost>;
  /** A job has sat queued with no worker picking it up. */
  waitingForWorker: boolean;
  run: {
    id: string;
    name: string;
    aspectRatio: '9:16' | '1:1' | '16:9';
    audioSeconds: number | null;
    audioUrl: string | null;
    words: { word: string; start: number; end: number }[] | null;
  };
  segments: EditorSegment[];
  assets: ClipAsset[];
  characters: { key: string; description: string }[];
  project: {
    captionStyle: CaptionStyle;
    headline: Record<string, unknown> | null;
    musicUrl: string | null;
    /** Level of the music bed under the voice, 0-1. */
    musicVolume?: number | null;
    exportUrl: string | null;
    speed: number;
    exportSpeed: number | null;
  };
}

/**
 * m:ss.cc — hundredths shown: whole seconds made a 12.28s ad read "0:12", as
 * if 0.28s of it had gone missing next to the 12.28s reference.
 */
export function formatTime(s: number): string {
  const cs = Math.round(Math.max(0, s) * 100);
  const m = Math.floor(cs / 6000);
  const sec = (cs % 6000) / 100;
  return `${m}:${sec.toFixed(2).padStart(5, '0')}`;
}

/** Stable hue per URL so mock clips are visually distinguishable. */
function hashHue(input: string): number {
  let h = 0;
  for (let i = 0; i < input.length; i++) h = (h * 31 + input.charCodeAt(i)) >>> 0;
  return h % 360;
}

/** Whether a URL points at video rather than a still. Judged by extension. */
export function isVideoUrl(url: string): boolean {
  return /\.(mp4|webm|mov|m4v)(\?|#|$)/i.test(url);
}

/**
 * Renders a real media URL when there is one, and a deterministic coloured
 * placeholder when the provider is mocked (`mock://...`). Without this the
 * whole editor is a wall of broken images against mock data, and you cannot
 * tell one clip from another while building it.
 */
export function ClipThumb(props: {
  url: string | null;
  label?: string;
  className?: string;
  rounded?: string;
}) {
  const { url, label } = props;
  const isMock = !url || url.startsWith('mock://');

  // A clip URL handed to <img> renders as a broken-image icon — which is what
  // the whole timeline and the canvas showed once runs held real mp4s. Video
  // is drawn as its first frame instead, so the wrong kind of URL can never
  // break a thumbnail.
  if (!isMock && isVideoUrl(url!)) {
    return (
      <video
        src={`${url}#t=0.1`}
        muted
        playsInline
        preload="metadata"
        aria-label={label ?? ''}
        className={`h-full w-full object-cover ${props.rounded ?? ''} ${props.className ?? ''}`}
      />
    );
  }

  if (!isMock) {
    return (
      // eslint-disable-next-line @next/next/no-img-element
      <img
        src={url}
        alt={label ?? ''}
        className={`h-full w-full object-cover ${props.rounded ?? ''} ${props.className ?? ''}`}
      />
    );
  }

  const hue = hashHue(url ?? label ?? 'empty');
  const style: CSSProperties = {
    background: `linear-gradient(140deg, hsl(${hue} 62% 62%), hsl(${(hue + 48) % 360} 58% 38%))`,
  };
  return (
    <div
      style={style}
      className={`grid h-full w-full place-items-center ${props.rounded ?? ''} ${props.className ?? ''}`}
    >
      {!url && <span className="text-caption font-medium text-white/80">No clip</span>}
    </div>
  );
}

/**
 * The canvas half of a caption animation.
 *
 * The export renderer has always animated captions (lib/render/captions.ts);
 * the canvas never did, so choosing word-pop, fade or slide-up changed the
 * exported ad and left the preview identical. Durations are copied from the
 * renderer's ASS tags — 120ms pop from 112%, 80ms fade in, 140ms rise — and
 * the element must be keyed per word so the animation restarts on each one.
 */
export function captionAnimation(animation: CaptionStyle['animation'], inMs?: number): CSSProperties {
  // The reference's own entrance length when the style was copied from one.
  const ms = (fallback: number) => `${typeof inMs === 'number' ? inMs : fallback}ms`;
  switch (animation) {
    case 'word-pop':
      return { animation: `cap-pop ${ms(120)} ease-out`, display: 'inline-block' };
    case 'fade':
      return { animation: `cap-fade ${ms(80)} linear`, display: 'inline-block' };
    case 'slide-up':
      return { animation: `cap-slide ${ms(140)} ease-out`, display: 'inline-block' };
    default:
      return {};
  }
}

/** Turn a caption style into inline CSS for the canvas overlay. */
export function captionCss(style: CaptionStyle, scale = 1): CSSProperties {
  const strokeW = Math.max(1, Math.round(3 * scale));
  const boxed = style.treatment.endsWith('-box') || style.treatment === 'soft-rounded';
  return {
    fontFamily: `${style.font}, system-ui, sans-serif`,
    fontWeight: 800,
    fontSize: `${Math.round(30 * scale)}px`,
    lineHeight: 1.15,
    color: style.fill,
    opacity: style.opacity,
    textTransform:
      style.case === 'upper' ? 'uppercase' : style.case === 'lower' ? 'lowercase' : 'none',
    background: boxed ? style.background : 'transparent',
    padding: boxed ? `${Math.round(4 * scale)}px ${Math.round(10 * scale)}px` : 0,
    borderRadius: style.treatment === 'soft-rounded' ? `${Math.round(10 * scale)}px` : 0,
    WebkitTextStrokeWidth: boxed || style.treatment === 'soft-shadow' ? 0 : strokeW,
    WebkitTextStrokeColor: style.outline,
    paintOrder: 'stroke fill',
    ...(style.treatment === 'soft-shadow'
      ? { fontWeight: 500, textShadow: `0 ${Math.max(1, Math.round(2 * scale))}px ${Math.round(6 * scale)}px rgba(0,0,0,0.55)` }
      : {}),
  };
}

export function Chip({ children, tone }: { children: React.ReactNode; tone?: string }) {
  return (
    <span
      className={`inline-flex h-6 max-w-full items-center truncate rounded-full border px-2 text-caption ${
        tone ?? 'border-line bg-subtle text-ink-2'
      }`}
    >
      {children}
    </span>
  );
}

/**
 * A shot's on-screen text in the social caption look, as the export draws it
 * (lib/render/captions.ts "Social"): white, regular weight, soft shadow,
 * centred on its line at its letter height. Sized in cqh, so the parent must
 * be a size container (the canvas is).
 *
 * With captionStyle (the project's style, overlayLook "caption"): drawn in that
 * look instead, at the same line and letter height, as the export's "Overlay" event.
 */
export function SocialOverlay({ text, overlayStyle, captionStyle }: { text: string; overlayStyle: OverlayStyle; captionStyle?: CaptionStyle }) {
  const at = overlayPlacement(overlayStyle);
  const fontSize = at.height / CAP_HEIGHT_PER_EM;
  // The export's font size counts the whole line height, 1.33 em on this face. 9:16 is the tightest format we make.
  const glowSize = (fontSize * glowTitleScale(displayText(text), fontSize * (16 / 9))) / 1.33;
  if (captionStyle) {
    return (
      <div className="pointer-events-none absolute inset-x-[6%] grid -translate-y-1/2 place-items-center text-center" style={{ top: `${at.y * 100}%` }}>
        <span
          style={{
            ...captionCss(captionStyle),
            fontSize: `${(at.height / CAP_HEIGHT_PER_EM) * 100}cqh`,
            whiteSpace: 'pre-line',
            ...captionAnimation('fade'),
          }}
        >
          {displayText(text)}
        </span>
      </div>
    );
  }
  return (
    <div
      className={`pointer-events-none absolute ${overlayStyle.glow ? 'inset-x-[3%]' : 'inset-x-[6%]'} grid -translate-y-1/2 place-items-center text-center`}
      style={{ top: `${at.y * 100}%` }}
    >
      <span
        style={{
          fontFamily: overlayStyle.glow ? '"Segoe UI Black", "Segoe UI", system-ui, sans-serif' : '"Segoe UI", system-ui, sans-serif',
          fontWeight: overlayStyle.glow ? 900 : 600,
          fontSize: `${(overlayStyle.glow ? glowSize : fontSize) * 100}cqh`,
          ...(overlayStyle.glow ? { letterSpacing: `${-GLOW_TITLE_TIGHTEN * 1.33}em` } : {}),
          lineHeight: overlayStyle.glow ? 1.33 : 1.2,
          // The reference's measured look (lib/social/onScreenText.ts), as the export draws it.
          color: overlayStyle.colour ?? (overlayStyle.plate ? '#000' : '#fff'),
          ...(overlayStyle.plate
            ? { background: overlayStyle.plate, padding: '0.2em 0.35em', boxDecorationBreak: 'clone', WebkitBoxDecorationBreak: 'clone' }
            : overlayStyle.outline
              ? { WebkitTextStroke: `0.12em ${overlayStyle.outline}`, paintOrder: 'stroke fill', ...(overlayStyle.glow ? { WebkitTextStroke: `0.18em ${overlayStyle.outline}`, filter: `drop-shadow(0 0 0.15em ${overlayStyle.glow}) drop-shadow(0 0 0.2em ${overlayStyle.glow})` } : {}) }
              : { textShadow: '0 0.15cqh 0.5cqh rgba(0,0,0,0.6)' }),
          whiteSpace: 'pre-line',
          ...captionAnimation('fade'),
        }}
      >
        {displayText(text)}
      </span>
    </div>
  );
}
