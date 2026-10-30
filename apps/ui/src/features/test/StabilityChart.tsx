import type { CaptureSample } from '@/api/types';
import { useT } from '@/i18n';
import type { Palette } from '@/lib/canvas';
import css from './StabilityChart.module.css';
import { radius, type StabilityChartData } from './stickStability';

const W = 300;
const H = 110;
const PAD = 4;

interface Series {
  label: string;
  color: string;
  value: (s: CaptureSample) => number;
}

/** One step of the test: values over time, in % of the travel. */
function Trace({
  title,
  samples,
  series,
  range,
  palette,
}: {
  title: string;
  samples: CaptureSample[];
  series: Series[];
  range: [number, number];
  palette?: Palette;
}) {
  const t = useT();
  const [lo, hi] = range;
  const end = samples[samples.length - 1]?.t ?? 0;
  const x = (us: number) => PAD + (end ? (us / end) * (W - 2 * PAD) : 0);
  // Values outside the range (an isolated spike) are drawn clipped at the border.
  const y = (v: number) =>
    H - PAD - ((Math.min(hi, Math.max(lo, v)) - lo) / (hi - lo || 1)) * (H - 2 * PAD);
  const pct = (v: number) => `${(v * 100).toFixed(Math.abs(hi - lo) < 0.2 ? 1 : 0)}%`;
  const secs = (end / 1e6).toFixed(1);
  const label = t('test.stability.chart.label', {
    step: title,
    secs,
    lo: pct(lo),
    hi: pct(hi),
    series: series.map((s) => s.label).join(', '),
  });
  return (
    <figure className={css.trace}>
      <figcaption>
        <span>{title}</span>
        <span className={css.legend} aria-hidden="true">
          {series.map((s) => (
            <span key={s.label}>
              <i style={{ background: s.color }} /> {s.label}
            </span>
          ))}
        </span>
      </figcaption>
      {samples.length ? (
        <svg viewBox={`0 0 ${W} ${H + 14}`} role="img" aria-label={label}>
          <rect
            x={PAD}
            y={PAD}
            width={W - 2 * PAD}
            height={H - 2 * PAD}
            fill="none"
            stroke={palette?.line ?? 'var(--line)'}
          />
          {lo < 0 && hi > 0 && (
            <line
              x1={PAD}
              x2={W - PAD}
              y1={y(0)}
              y2={y(0)}
              stroke={palette?.lineStrong ?? 'var(--line-strong)'}
              strokeDasharray="3 3"
            />
          )}
          {series.map((s) => (
            <polyline
              key={s.label}
              fill="none"
              stroke={s.color}
              strokeWidth={1.2}
              strokeLinejoin="round"
              points={samples
                .map((p) => `${x(p.t).toFixed(1)},${y(s.value(p)).toFixed(1)}`)
                .join(' ')}
            />
          ))}
          <g className={css.axis} fill={palette?.muted ?? 'var(--text-muted)'}>
            <text x={PAD + 2} y={PAD + 9}>
              {pct(hi)}
            </text>
            <text x={PAD + 2} y={H - PAD - 3}>
              {pct(lo)}
            </text>
            <text x={PAD} y={H + 11}>
              0 s
            </text>
            <text x={W - PAD} y={H + 11} textAnchor="end">
              {secs} s
            </text>
          </g>
        </svg>
      ) : (
        <p className={css.empty}>{t('test.stability.chart.skipped')}</p>
      )}
    </figure>
  );
}

const mean = (v: number[]) => (v.length ? v.reduce((a, b) => a + b, 0) / v.length : 0);

/**
 * A range around `center` that fits 99 % of the values and at least ±`min`,
 * so a few spikes do not flatten the noise the chart is there to show.
 */
function around(values: number[], center: number, min: number): [number, number] {
  const devs = values.map((v) => Math.abs(v - center)).sort((a, b) => a - b);
  const dev = Math.max(min, devs[Math.floor(devs.length * 0.99)] ?? 0) * 1.15;
  return [center - dev, center + dev];
}

/**
 * Value over time for the three steps: both axes at rest (as distance from
 * where the stick rested), the radius during the slow sweep and at the edge.
 * The metrics table next to it is the text alternative.
 */
export function StabilityChart({ data, palette }: { data: StabilityChartData; palette?: Palette }) {
  const t = useT();
  const raw = palette?.raw ?? 'var(--sig-raw)';
  const alt = palette?.alt ?? 'var(--sig-alt)';
  const cal = palette?.cal ?? 'var(--sig-cal)';
  const mx = mean(data.rest.map((s) => s.x));
  const my = mean(data.rest.map((s) => s.y));
  const restDev = data.rest.flatMap((s) => [s.x - mx, s.y - my]);
  const sweepPeak = Math.max(1, ...data.sweep.map(radius));
  const edgeR = data.edge.map(radius);
  return (
    <div className={css.chart} data-testid="stability-chart">
      <Trace
        title={t('test.stability.steps.rest')}
        samples={data.rest}
        series={[
          { label: 'X', color: raw, value: (s) => s.x - mx },
          { label: 'Y', color: alt, value: (s) => s.y - my },
        ]}
        range={around(restDev, 0, 0.02)}
        palette={palette}
      />
      <Trace
        title={t('test.stability.steps.sweep')}
        samples={data.sweep}
        series={[{ label: t('test.stability.chart.radius'), color: cal, value: radius }]}
        range={[0, sweepPeak * 1.05]}
        palette={palette}
      />
      <Trace
        title={t('test.stability.steps.edge')}
        samples={data.edge}
        series={[{ label: t('test.stability.chart.radius'), color: cal, value: radius }]}
        range={around(edgeR, mean(edgeR), 0.02)}
        palette={palette}
      />
    </div>
  );
}
