'use client';

import { useEffect, useState } from 'react';
import { Card, CardHeader, Empty, Notice, Table, Td, Th } from '@/components/ui';

interface Series {
  id: string;
  label: string;
  values: number[];
}

interface Row {
  id: string;
  label: string;
  kind: string;
  unit: 'jobs' | 'calls';
  today: number;
  week: number;
  spark: number[];
  refusals: number;
  reading: string | null;
  near: boolean;
}

interface Data {
  days: string[];
  series: Series[];
  rows: Row[];
  tiles: { jobsToday: number; jobsWeek: number; callsWeek: number; refusalsWeek: number; nearLimit: number };
  hasHistory: boolean;
}

/**
 * Categorical slots 1–4 of the validated reference palette, in fixed order
 * (validator: light mode all checks pass; slots 3–4 sit under 3:1 on the
 * surface, so the chart always has a legend, labels and a table view). The
 * cards are always white, so the light steps are the ones in use.
 */
const COLOR: Record<string, string> = { flow: '#2a78d6', chatgpt: '#eb6834', codex: '#1baf7a', claude: '#eda100' };

const dayLabel = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric' });

function Tile({ label, value, note, tone = 'text-ink' }: { label: string; value: string; note?: string; tone?: string }) {
  return (
    <div className="min-w-0 rounded-card border border-line bg-surface px-4 py-3">
      <p className="text-[13px] text-ink-3">{label}</p>
      <p className={`mt-0.5 text-[24px] font-semibold tracking-tight tabular-nums ${tone}`}>{value}</p>
      {note && <p className="text-[13px] text-ink-3">{note}</p>}
    </div>
  );
}

/** Jobs per day, stacked by kind of account. One axis, thin bars, 2px surface gaps, a tooltip per day. */
function JobsChart({ days, series }: { days: string[]; series: Series[] }) {
  const [hover, setHover] = useState<number | null>(null);
  const shown = series.filter((s) => s.values.some((v) => v > 0));
  const totals = days.map((_, i) => shown.reduce((s, x) => s + x.values[i], 0));
  const max = Math.max(1, ...totals);
  // A round axis top: 1, 2, 5, 10, 20, 50…
  const step = [1, 2, 5].map((m) => m * 10 ** Math.floor(Math.log10(max))).find((s) => s * 4 >= max) ?? 10 ** Math.ceil(Math.log10(max));
  const top = Math.ceil(max / step) * step;
  const W = 640;
  const H = 220;
  const pad = { l: 34, r: 8, t: 10, b: 26 };
  const band = (W - pad.l - pad.r) / days.length;
  const barW = Math.min(24, band * 0.5);
  const y = (v: number) => pad.t + (H - pad.t - pad.b) * (1 - v / top);
  const ticks = Array.from({ length: Math.round(top / step) + 1 }, (_, i) => i * step);

  return (
    <div className="relative">
      <svg viewBox={`0 0 ${W} ${H}`} className="w-full" role="img" aria-label={`Jobs per day over the last 7 days: ${totals.join(', ')}`}>
        {ticks.map((t) => (
          <g key={t}>
            <line x1={pad.l} x2={W - pad.r} y1={y(t)} y2={y(t)} stroke="#e7e6e2" strokeWidth={1} />
            <text x={pad.l - 6} y={y(t) + 3.5} textAnchor="end" fontSize={10} fill="#8a8984">
              {t}
            </text>
          </g>
        ))}
        {days.map((d, i) => {
          const cx = pad.l + band * i + band / 2;
          let acc = 0;
          const parts = shown.map((s) => ({ s, v: s.values[i] })).filter((p) => p.v > 0);
          return (
            <g key={d}>
              {parts.map((p, j) => {
                const y0 = y(acc);
                acc += p.v;
                const y1 = y(acc);
                const isTop = j === parts.length - 1;
                // 2px surface gap between stacked segments; only the top segment gets the rounded data-end.
                const h = Math.max(0, y0 - y1 - (j > 0 ? 2 : 0));
                const yy = y1;
                const r = isTop ? Math.min(4, h / 2) : 0;
                const x = cx - barW / 2;
                const d =
                  r > 0
                    ? `M${x},${yy + h} V${yy + r} Q${x},${yy} ${x + r},${yy} H${x + barW - r} Q${x + barW},${yy} ${x + barW},${yy + r} V${yy + h} Z`
                    : `M${x},${yy + h} V${yy} H${x + barW} V${yy + h} Z`;
                return <path key={p.s.id} d={d} fill={COLOR[p.s.id]} opacity={hover === null || hover === i ? 1 : 0.45} />;
              })}
              {totals[i] > 0 && (
                <text x={cx} y={y(totals[i]) - 5} textAnchor="middle" fontSize={10.5} fill="#52514e" className="tabular-nums">
                  {totals[i]}
                </text>
              )}
              <text x={cx} y={H - 8} textAnchor="middle" fontSize={10.5} fill={i === days.length - 1 ? '#0b0b0b' : '#8a8984'}>
                {i === days.length - 1 ? 'Today' : dayLabel(d)}
              </text>
              {/* Hit target: the whole day column, bigger than the bar. */}
              <rect
                x={pad.l + band * i}
                y={pad.t}
                width={band}
                height={H - pad.t - pad.b}
                fill="transparent"
                onMouseEnter={() => setHover(i)}
                onMouseLeave={() => setHover(null)}
              />
            </g>
          );
        })}
        <line x1={pad.l} x2={W - pad.r} y1={y(0)} y2={y(0)} stroke="#c9c8c2" strokeWidth={1} />
      </svg>
      {hover !== null && (
        <div
          className="pointer-events-none absolute top-1 z-10 min-w-[170px] rounded-control border border-line bg-surface px-3 py-2 text-[13px] shadow-pop"
          style={{ left: `clamp(0px, calc(${((pad.l + band * hover + band / 2) / W) * 100}% - 85px), calc(100% - 170px))` }}
        >
          <p className="mb-1 font-medium">{hover === days.length - 1 ? 'Today' : dayLabel(days[hover])}</p>
          {series.map((s) => (
            <p key={s.id} className="flex items-center gap-2 text-ink">
              <span className="inline-block h-2 w-2 rounded-sm" style={{ background: COLOR[s.id] }} />
              <span className="flex-1">{s.label}</span>
              <span className="tabular-nums">{s.values[hover]}</span>
            </p>
          ))}
          <p className="mt-1 border-t border-line pt-1 text-right font-medium tabular-nums">{totals[hover]} jobs</p>
        </div>
      )}
      <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-[13px] text-ink-2">
        {series.map((s) => (
          <span key={s.id} className="flex items-center gap-1.5">
            <span className="inline-block h-2.5 w-2.5 rounded-sm" style={{ background: COLOR[s.id] }} />
            {s.label} <span className="tabular-nums text-ink-3">{s.values.reduce((a, b) => a + b, 0)}</span>
          </span>
        ))}
      </div>
    </div>
  );
}

/** Seven tiny bars, oldest first, in the row's own scale: the trend at a glance. */
function Spark({ values, color }: { values: number[]; color: string }) {
  const max = Math.max(1, ...values);
  return (
    <svg viewBox="0 0 56 16" className="h-4 w-14" aria-hidden>
      {values.map((v, i) => {
        const h = v ? Math.max(2, (v / max) * 14) : 1;
        return <rect key={i} x={i * 8} y={16 - h} width={6} height={h} rx={1} fill={v ? color : '#e7e6e2'} />;
      })}
    </svg>
  );
}

/** Settings › Usage: jobs and credits per account, day by day. */
export function UsageSection() {
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    const load = () =>
      fetch('/api/settings/usage', { cache: 'no-store' })
        .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`usage ${r.status}`))))
        .then((j) => alive && setData(j))
        .catch((e) => alive && setError(String(e?.message ?? e)));
    void load();
    const t = setInterval(load, 60_000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, []);

  if (error) return <Notice tone="danger">Could not read usage: {error}</Notice>;
  if (!data) return <p className="text-body text-ink-3">Reading…</p>;

  const { tiles } = data;
  const rows = [...data.rows].sort((a, b) => (a.unit === b.unit ? b.week - a.week : a.unit === 'jobs' ? -1 : 1));
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Tile label="Jobs today" value={String(tiles.jobsToday)} />
        <Tile label="Jobs, last 7 days" value={String(tiles.jobsWeek)} note={tiles.callsWeek ? `+ ${tiles.callsWeek} API key requests` : undefined} />
        <Tile
          label="Refusals, last 7 days"
          value={String(tiles.refusalsWeek)}
          tone={tiles.refusalsWeek ? 'text-warn' : 'text-ink'}
          note="rests and lost sign-ins"
        />
        <Tile
          label="Near a limit"
          value={String(tiles.nearLimit)}
          tone={tiles.nearLimit ? 'text-danger' : 'text-ink'}
          note="≥ 80% used or < 100 credits"
        />
      </div>

      <Card>
        <CardHeader title="Jobs per day" description="Jobs started on plan accounts, by kind. API keys are counted as requests in the table below." />
        {!data.hasHistory && data.series.every((s) => s.values.every((v) => !v)) ? (
          <Empty title="No jobs counted yet">Counts start today, as jobs run.</Empty>
        ) : (
          <JobsChart days={data.days} series={data.series} />
        )}
      </Card>

      <Card>
        <CardHeader title="Per account" />
        <Table className="min-w-[600px]">
          <thead>
            <tr>
              <Th>Account</Th>
              <Th numeric>Today</Th>
              <Th numeric>7 days</Th>
              <Th>Trend</Th>
              <Th numeric>Refusals</Th>
              <Th>Last reading</Th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id}>
                <Td className="max-w-[240px]">
                  <span className="flex min-w-0 items-center gap-2">
                    <span className="inline-block size-2 shrink-0 rounded-sm" style={{ background: COLOR[r.kind] ?? '#b9b8b2' }} />
                    <span className="truncate text-ink" title={r.label}>
                      {r.label}
                    </span>
                    {r.unit === 'calls' && <span className="shrink-0 text-caption text-ink-3">requests</span>}
                  </span>
                </Td>
                <Td numeric>{r.today}</Td>
                <Td numeric>{r.week}</Td>
                <Td>
                  <Spark values={r.spark} color={COLOR[r.kind] ?? '#8a8984'} />
                </Td>
                <Td numeric className={r.refusals ? 'text-warn' : 'text-ink-3'}>
                  {r.refusals}
                </Td>
                <Td className={`max-w-[220px] ${r.near ? 'font-medium text-danger' : ''}`}>
                  <span className="line-clamp-2 break-words" title={r.reading ?? undefined}>
                    {r.reading ?? <span className="text-ink-4">—</span>}
                    {r.near && ' · near limit'}
                  </span>
                </Td>
              </tr>
            ))}
          </tbody>
        </Table>
      </Card>
    </div>
  );
}
