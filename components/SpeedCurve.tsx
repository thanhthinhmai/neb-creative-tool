'use client';

import { useRef, useState } from 'react';
import { buttonClass } from '@/components/ui';

/**
 * A shot's speed as a graph (customer feedback 2026-12-01: "adjust the shots'
 * speed with a graph, or some way to take exactly the frames needed").
 *
 * Across: the shot's time, 0 → its length. Up: where in the kept stretch of the
 * model's clip that moment shows, from "Use from" to "Use to". A straight line is
 * one even speed; steeper = faster, flatter = slower, flat = the frame holds.
 * The points are dragged up and down; it is stored as ClipPost.warp knots
 * [shot second, clip second] (lib/social/replica.ts warpExpr), the same re-timing
 * the auto-fix makes.
 *
 * `curve` is [x, u] pairs, both 0–1 (x along the shot, u through the stretch),
 * rising, starting at [0,0] and ending at [1,1]; null = even speed.
 */
export type Curve = [number, number][];

export const PRESETS: { id: string; label: string; curve: Curve | null }[] = [
  { id: 'even', label: 'Even', curve: null },
  { id: 'ease-in', label: 'Slow → fast', curve: [[0, 0], [0.25, 0.1], [0.5, 0.3], [0.75, 0.6], [1, 1]] },
  { id: 'ease-out', label: 'Fast → slow', curve: [[0, 0], [0.25, 0.4], [0.5, 0.7], [0.75, 0.9], [1, 1]] },
  { id: 'slow-middle', label: 'Slow middle', curve: [[0, 0], [0.25, 0.38], [0.5, 0.5], [0.75, 0.62], [1, 1]] },
  { id: 'hold-end', label: 'Hold the end', curve: [[0, 0], [0.25, 0.33], [0.5, 0.67], [0.75, 1], [1, 1]] },
];

/** Five editable points on an even line: the start of a hand-drawn curve. */
const EVEN5: Curve = [[0, 0], [0.25, 0.25], [0.5, 0.5], [0.75, 0.75], [1, 1]];

/** The curve of a stored warp, relative to its stretch; null when there is none or it is a straight line. */
export function curveOf(warp: [number, number][] | undefined, shotSeconds: number, fromS: number, toS: number): Curve | null {
  if (!warp || warp.length < 2 || !(shotSeconds > 0) || !(toS > fromS)) return null;
  const c: Curve = warp.map(([o, s]) => [clamp01(o / shotSeconds), clamp01((s - fromS) / (toS - fromS))]);
  c[0] = [0, 0];
  c[c.length - 1] = [1, 1];
  return isEven(c) ? null : c;
}

/** The warp knots for the curve over this stretch, or undefined for even speed. */
export function warpOf(curve: Curve | null, shotSeconds: number, fromS: number, toS: number): [number, number][] | undefined {
  if (!curve || isEven(curve)) return undefined;
  return curve.map(([x, u]) => [+(x * shotSeconds).toFixed(3), +(fromS + u * (toS - fromS)).toFixed(3)]);
}

function isEven(c: Curve): boolean {
  return c.every(([x, u]) => Math.abs(x - u) < 0.005);
}

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

const W = 320;
const H = 150;
const PAD = { l: 34, r: 10, t: 18, b: 22 };
const px = (x: number) => PAD.l + x * (W - PAD.l - PAD.r);
const py = (u: number) => H - PAD.b - u * (H - PAD.t - PAD.b);

export function SpeedCurve(props: {
  curve: Curve | null;
  onChange: (c: Curve | null) => void;
  shotSeconds: number;
  /** The kept stretch of the model's clip, in its seconds. */
  fromS: number;
  toS: number;
  disabled?: boolean;
}) {
  const svg = useRef<SVGSVGElement>(null);
  const [drag, setDrag] = useState<number | null>(null);
  const c = props.curve ?? EVEN5;
  const span = props.toS - props.fromS;
  const base = span / props.shotSeconds;

  const move = (e: React.PointerEvent) => {
    if (drag === null || !svg.current) return;
    const r = svg.current.getBoundingClientRect();
    const u = clamp01(1 - ((e.clientY - r.top) * (H / r.height) - PAD.t) / (H - PAD.t - PAD.b));
    // Rising: a point stays between its neighbours (equal = a hold).
    const lo = c[drag - 1]?.[1] ?? 0;
    const hi = c[drag + 1]?.[1] ?? 1;
    const next = c.map((p, i) => (i === drag ? ([p[0], +Math.min(hi, Math.max(lo, u)).toFixed(3)] as [number, number]) : p));
    props.onChange(isEven(next) ? null : next);
  };

  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="text-caption text-ink-3">Speed:</span>
        {PRESETS.map((p) => (
          <button
            key={p.id}
            type="button"
            disabled={props.disabled}
            className={buttonClass(sameCurve(props.curve, p.curve) ? 'primary' : 'secondary', 'sm')}
            onClick={() => props.onChange(p.curve)}
          >
            {p.label}
          </button>
        ))}
      </div>
      <svg
        ref={svg}
        viewBox={`0 0 ${W} ${H}`}
        className={`w-full max-w-[420px] touch-none select-none rounded-control border border-line bg-white ${props.disabled ? 'opacity-60' : ''}`}
        onPointerMove={move}
        onPointerUp={() => setDrag(null)}
        onPointerLeave={() => setDrag(null)}
        role="img"
        aria-label="Speed curve: drag the points up for faster, down for slower"
      >
        {/* Grid and axes. */}
        {[0, 0.25, 0.5, 0.75, 1].map((g) => (
          <g key={g}>
            <line x1={px(g)} x2={px(g)} y1={py(0)} y2={py(1)} stroke="currentColor" strokeOpacity={0.08} />
            <line x1={px(0)} x2={px(1)} y1={py(g)} y2={py(g)} stroke="currentColor" strokeOpacity={0.08} />
          </g>
        ))}
        <text x={px(0)} y={H - 6} fontSize={9} fill="currentColor" opacity={0.55}>0s</text>
        <text x={px(1)} y={H - 6} fontSize={9} fill="currentColor" opacity={0.55} textAnchor="end">
          shot {props.shotSeconds.toFixed(2)}s
        </text>
        <text x={4} y={py(0) + 3} fontSize={9} fill="currentColor" opacity={0.55}>{props.fromS.toFixed(2)}s</text>
        <text x={4} y={py(1) + 3} fontSize={9} fill="currentColor" opacity={0.55}>{props.toS.toFixed(2)}s</text>
        {/* Even speed, for comparison. */}
        <line x1={px(0)} y1={py(0)} x2={px(1)} y2={py(1)} stroke="currentColor" strokeOpacity={0.2} strokeDasharray="3 3" />
        {/* Each stretch's speed, over it. */}
        {c.slice(1).map((p, i) => {
          const a = c[i];
          const dx = p[0] - a[0];
          if (dx <= 0) return null;
          const sp = ((p[1] - a[1]) / dx) * base;
          return (
            <text key={i} x={(px(a[0]) + px(p[0])) / 2} y={11} fontSize={9} textAnchor="middle" fill="currentColor" opacity={0.7}>
              {sp < 0.01 ? 'hold' : `${sp.toFixed(2)}×`}
            </text>
          );
        })}
        <polyline points={c.map(([x, u]) => `${px(x)},${py(u)}`).join(' ')} fill="none" stroke="var(--color-accent)" strokeWidth={2} />
        {c.map(([x, u], i) =>
          i === 0 || i === c.length - 1 ? null : (
            <circle
              key={i}
              cx={px(x)}
              cy={py(u)}
              r={drag === i ? 7 : 5.5}
              fill="white"
              stroke="var(--color-accent)"
              strokeWidth={2}
              className={props.disabled ? '' : 'cursor-ns-resize'}
              onPointerDown={(e) => {
                if (props.disabled) return;
                (e.currentTarget.ownerSVGElement ?? e.currentTarget).setPointerCapture?.(e.pointerId);
                setDrag(i);
              }}
            />
          ),
        )}
      </svg>
      <p className="text-caption text-ink-3">
        Up = later in the clip. A steeper line plays faster, a flatter one slower, a flat one holds the frame. The numbers on top are each part&apos;s speed against real time.
      </p>
    </div>
  );
}

function sameCurve(a: Curve | null, b: Curve | null): boolean {
  if (!a || !b) return !a && !b;
  return a.length === b.length && a.every((p, i) => Math.abs(p[0] - b[i][0]) < 0.005 && Math.abs(p[1] - b[i][1]) < 0.005);
}
