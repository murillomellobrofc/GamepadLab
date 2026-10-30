import type {
  CaptureSample,
  ControllerInfo,
  HealthPrecision,
  HistorySession,
  StabilityGrade,
  StabilityMetrics,
  StabilityReport,
  StickSide,
} from '@/api/types';

/**
 * Step pacing for the stick stability test. The grading itself lives in
 * crates/calibration/src/stick_stability.rs; nothing here judges the stick.
 */
export type StabilityStep = 'rest' | 'sweep' | 'edge';
export const STEPS: StabilityStep[] = ['rest', 'sweep', 'edge'];

/** Released for 10 s and held at the edge for 5 s. */
export const REST_MS = 10_000;
export const EDGE_MS = 5_000;
/** The rest timer starts once the stick has stayed put this long… */
export const STILL_MS = 500;
/** …within this spread (well above the noise a bad stick shows at rest). */
export const STILL_SPREAD = 0.08;
/** Moving this far from where it settled restarts the rest step. */
export const REST_MOVED = 0.25;
/** Sweep: past this radius it reached the edge (the analysis wants 0.85)… */
export const SWEEP_EDGE = 0.9;
/** …and back under this one for `SWEEP_HOME_MS` it is home again. */
export const SWEEP_HOME = 0.2;
export const SWEEP_HOME_MS = 300;
/** Faster than this to the edge and the sweep is asked again, slower. */
export const SWEEP_MIN_OUT_MS = 500;
/** Edge: the hold timer starts at this radius and is lost under the lower one. */
export const EDGE_IN = 0.88;
export const EDGE_OUT = 0.75;

export const radius = (p: { x: number; y: number }) => Math.hypot(p.x, p.y);

/** Whether every reading of the window stays within `STILL_SPREAD` on both axes. */
export function isStill(window: { x: number; y: number }[]): boolean {
  if (!window.length) return false;
  const xs = window.map((p) => p.x);
  const ys = window.map((p) => p.y);
  const spread = (v: number[]) => Math.max(...v) - Math.min(...v);
  return spread(xs) <= STILL_SPREAD && spread(ys) <= STILL_SPREAD;
}

export interface SweepTrack {
  phase: 'waiting' | 'out' | 'back' | 'done';
  peak: number;
  leftAt: number | null;
  edgeAt: number | null;
  homeSince: number | null;
  /** It came back without reaching the edge at least once. */
  short: boolean;
}

export const SWEEP_START: SweepTrack = {
  phase: 'waiting',
  peak: 0,
  leftAt: null,
  edgeAt: null,
  homeSince: null,
  short: false,
};

/** Follows a slow sweep from live readings (`now` in ms). */
export function trackSweep(s: SweepTrack, r: number, now: number): SweepTrack {
  switch (s.phase) {
    case 'waiting':
      return r > SWEEP_HOME ? { ...s, phase: 'out', leftAt: now, peak: r } : s;
    case 'out':
      if (r >= SWEEP_EDGE) return { ...s, phase: 'back', edgeAt: now, peak: Math.max(s.peak, r) };
      if (r < SWEEP_HOME) return { ...SWEEP_START, short: true };
      return r > s.peak ? { ...s, peak: r } : s;
    case 'back': {
      const peak = Math.max(s.peak, r);
      if (r >= SWEEP_HOME) return { ...s, peak, homeSince: null };
      const since = s.homeSince ?? now;
      return now - since >= SWEEP_HOME_MS
        ? { ...s, phase: 'done', peak, homeSince: since }
        : { ...s, peak, homeSince: since };
    }
    default:
      return s;
  }
}

/** The sweep went to the edge too fast to tell a jump from a normal step. */
export const sweepTooFast = (s: SweepTrack) =>
  s.edgeAt !== null && s.leftAt !== null && s.edgeAt - s.leftAt < SWEEP_MIN_OUT_MS;

/**
 * Keeps, per time bucket, the readings with the lowest and highest value of
 * each key, so a one-sample spike survives in a small chart or a saved session.
 */
export function keepExtremes(
  samples: CaptureSample[],
  buckets: number,
  keys: ((s: CaptureSample) => number)[],
): CaptureSample[] {
  if (samples.length <= buckets * 2) return samples;
  const out = new Set<number>();
  const size = samples.length / buckets;
  for (let b = 0; b < buckets; b++) {
    const from = Math.floor(b * size);
    const to = Math.min(samples.length, Math.floor((b + 1) * size));
    for (const key of keys) {
      let lo = from;
      let hi = from;
      for (let i = from; i < to; i++) {
        if (key(samples[i]) < key(samples[lo])) lo = i;
        if (key(samples[i]) > key(samples[hi])) hi = i;
      }
      out.add(lo).add(hi);
    }
  }
  return [...out].sort((a, b) => a - b).map((i) => samples[i]);
}

export interface StabilityChartData {
  rest: CaptureSample[];
  sweep: CaptureSample[];
  edge: CaptureSample[];
}

const CHART_BUCKETS = 150;
/** Like the analysis (EDGE_SETTLE), the edge chart starts once the push is over. */
const EDGE_SETTLE = 0.05;

/** Reduces the three captures for the chart and the saved session. */
export function chartData(c: Partial<Record<StabilityStep, CaptureSample[]>>): StabilityChartData {
  const axes = [(s: CaptureSample) => s.x, (s: CaptureSample) => s.y];
  return {
    rest: keepExtremes(c.rest ?? [], CHART_BUCKETS, axes),
    sweep: keepExtremes(c.sweep ?? [], CHART_BUCKETS, [radius]),
    edge: keepExtremes(fromEdge(c.edge ?? []), CHART_BUCKETS, [radius]),
  };
}

function fromEdge(samples: CaptureSample[]): CaptureSample[] {
  const r = samples.map(radius).sort((a, b) => a - b);
  const typical = r[Math.floor(r.length / 2)] ?? 0;
  const start = samples.findIndex((s) => radius(s) >= typical - EDGE_SETTLE);
  if (start <= 0) return samples;
  const t0 = samples[start].t;
  return samples.slice(start).map((s) => ({ ...s, t: s.t - t0 }));
}

export interface StickResult {
  report: StabilityReport;
  chart: StabilityChartData;
}

/** What a saved stickStability session holds (besides the controller). */
export interface StabilityPayload {
  backend: string;
  precision: HealthPrecision;
  sticks: Partial<Record<StickSide, StickResult>>;
}

const POINTS: Record<StabilityGrade, number> = { stable: 100, warning: 50, unstable: 0 };
const RANK: Record<StabilityGrade, number> = { stable: 0, warning: 1, unstable: 2 };

/** History score: stable sticks count fully, "attention" half, unstable ones not at all. */
export function stabilityScore(sticks: Partial<Record<StickSide, StickResult>>): number | null {
  const grades = Object.values(sticks).map((s) => s!.report.before.grade);
  if (!grades.length) return null;
  return Math.round(grades.reduce((a, g) => a + POINTS[g], 0) / grades.length);
}

export const worstGrade = (grades: StabilityGrade[]): StabilityGrade =>
  grades.reduce<StabilityGrade>((a, g) => (RANK[g] > RANK[a] ? g : a), 'stable');

/** The precision a whole session was measured with (the coarsest of its sticks). */
export function sessionPrecision(reports: StabilityReport[]): HealthPrecision {
  let out: HealthPrecision | null = null;
  for (const r of reports) {
    const p = r.precision;
    if (!out) out = p;
    else if (p.kind === 'event' || out.kind === 'event') out = { kind: 'event' };
    else out = { kind: 'report', intervalUs: Math.max(out.intervalUs, p.intervalUs) };
  }
  return out ?? { kind: 'event' };
}

export type Previous =
  | { kind: 'none' }
  | { kind: 'otherBackend'; session: HistorySession; backend: string }
  | { kind: 'same'; session: HistorySession; payload: StabilityPayload };

/**
 * The latest saved measurement of this controller. Numbers from a different
 * backend (HID vs the system API) are not comparable, so those are only named.
 */
export function previousFor(
  sessions: HistorySession[],
  c: Pick<ControllerInfo, 'profileKey' | 'backend'>,
): Previous {
  const last = sessions
    .filter((s) => s.kind === 'stickStability' && s.controllerKey === c.profileKey)
    .sort((a, b) => b.id - a.id)[0];
  if (!last) return { kind: 'none' };
  const payload = last.payload as StabilityPayload | undefined;
  if (!payload?.sticks) return { kind: 'none' };
  if (payload.backend !== c.backend)
    return { kind: 'otherBackend', session: last, backend: payload.backend };
  return { kind: 'same', session: last, payload };
}

const pct = (v: number | undefined, d = 1) => (v == null ? '—' : `${(v * 100).toFixed(d)}%`);
const num = (v: number | undefined, d = 0) => (v == null ? '—' : v.toFixed(d));
const pair = (x: string, y: string) => `X ${x} · Y ${y}`;

/** Rows of the metrics table: key (i18n under test.stability.metrics) and one value per column. */
export function metricRows(columns: (StabilityMetrics | null | undefined)[]) {
  const row = (key: string, f: (m: StabilityMetrics) => string) => ({
    key,
    values: columns.map((m) => (m ? f(m) : '—')),
  });
  return [
    row('restP2p', (m) => (m.rest ? pair(pct(m.rest.x.p2p, 2), pct(m.rest.y.p2p, 2)) : '—')),
    row('restStd', (m) => (m.rest ? pair(pct(m.rest.x.std, 2), pct(m.rest.y.std, 2)) : '—')),
    row('restChanges', (m) =>
      m.rest ? pair(num(m.rest.x.changesPerSec), num(m.rest.y.changesPerSec)) : '—',
    ),
    row('restFlicker', (m) =>
      m.rest ? pair(num(m.rest.x.flickerPerSec), num(m.rest.y.flickerPerSec)) : '—',
    ),
    row('restSpikes', (m) => num(m.rest?.spikes)),
    row('sweepReversals', (m) =>
      m.sweep ? `${m.sweep.reversals} (${pct(m.sweep.largestReversal)})` : '—',
    ),
    row('sweepJumps', (m) => (m.sweep ? `${m.sweep.jumps} (${pct(m.sweep.largestStep)})` : '—')),
    row('sweepPeak', (m) => pct(m.sweep?.peakRadius, 0)),
    row('edgeJitter', (m) => pct(m.edge?.jitterP2p, 2)),
    row('edgeRange', (m) => pct(m.edge?.radiusP2p, 2)),
    row('edgeMean', (m) => pct(m.edge?.meanRadius, 0)),
  ];
}

/** Value shown with a reason: travel fractions as %, counts and rates as numbers. */
export function reasonValue(code: string, value: number): string {
  return code === 'restNoise' || code === 'edgeJitter' ? pct(value, 1) : num(value);
}
