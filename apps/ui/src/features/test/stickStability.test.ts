import { describe, expect, it } from 'vitest';
import type { HistorySession, StabilityMetrics, StabilityReport } from '@/api/types';
import fixture from '@/api/mock/fixtures/stick-stability.json';
import {
  SWEEP_EDGE,
  SWEEP_START,
  chartData,
  isStill,
  keepExtremes,
  metricRows,
  previousFor,
  sessionPrecision,
  stabilityScore,
  sweepTooFast,
  trackSweep,
  worstGrade,
  type StickResult,
} from './stickStability';

const left = fixture.left as StabilityReport;
const right = fixture.right as StabilityReport;
const result = (report: StabilityReport): StickResult => ({
  report,
  chart: { rest: [], sweep: [], edge: [] },
});

describe('trackSweep', () => {
  const run = (rs: number[], dt = 16) =>
    rs.reduce((s, r, i) => trackSweep(s, r, i * dt), SWEEP_START);
  const ramp = (from: number, to: number, n: number) =>
    Array.from({ length: n }, (_, i) => from + ((to - from) * i) / (n - 1));

  it('finishes after going to the edge and resting back home', () => {
    const s = run([
      0,
      ...ramp(0, 1, 60),
      ...ramp(1, 0, 60),
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
    ]);
    expect(s.phase).toBe('done');
    expect(s.peak).toBeCloseTo(1);
    expect(sweepTooFast(s)).toBe(false);
  });

  it('starts over when it comes back without reaching the edge', () => {
    const s = run([0, ...ramp(0, 0.6, 20), ...ramp(0.6, 0, 20)]);
    expect(s.phase).toBe('waiting');
    expect(s.short).toBe(true);
  });

  it('flags a flick to the edge as too fast', () => {
    const s = run([0, 0.3, 0.7, SWEEP_EDGE, ...new Array(30).fill(0)]);
    expect(s.phase).toBe('done');
    expect(sweepTooFast(s)).toBe(true);
  });

  it('needs to stay home a moment before finishing', () => {
    const s = run([0, ...ramp(0, 1, 60), ...ramp(1, 0, 40), 0, 0.3, 0]);
    expect(s.phase).toBe('back');
  });
});

describe('isStill', () => {
  it('accepts noise and rejects movement', () => {
    expect(
      isStill([
        { x: 0.01, y: 0 },
        { x: -0.02, y: 0.03 },
      ]),
    ).toBe(true);
    expect(
      isStill([
        { x: 0, y: 0 },
        { x: 0.2, y: 0 },
      ]),
    ).toBe(false);
    expect(isStill([])).toBe(false);
  });
});

describe('keepExtremes', () => {
  it('keeps a one-sample spike while shrinking the capture', () => {
    const samples = Array.from({ length: 2500 }, (_, i) => ({ t: i * 4000, x: 0, y: 0 }));
    samples[1234] = { t: 1234 * 4000, x: 0.22, y: -0.17 };
    const out = keepExtremes(samples, 150, [(s) => s.x, (s) => s.y]);
    expect(out.length).toBeLessThanOrEqual(600);
    expect(out).toContainEqual(samples[1234]);
    expect(out.map((s) => s.t)).toEqual([...out.map((s) => s.t)].sort((a, b) => a - b));
  });

  it('leaves short captures alone', () => {
    const samples = [{ t: 0, x: 0, y: 0 }];
    expect(chartData({ rest: samples }).rest).toBe(samples);
  });
});

describe('grades and scores', () => {
  it('uses the demo fixture the Rust analysis wrote', () => {
    expect(left.before.grade).toBe('unstable');
    expect(right.before.grade).toBe('stable');
    expect(stabilityScore({ left: result(left), right: result(right) })).toBe(50);
    expect(stabilityScore({})).toBeNull();
    expect(worstGrade(['stable', 'warning', 'stable'])).toBe('warning');
  });

  it('takes the coarsest precision of a session', () => {
    const hid = (us: number): StabilityReport => ({
      ...right,
      precision: { kind: 'report', intervalUs: us },
    });
    expect(sessionPrecision([hid(4000), hid(8000)])).toEqual({ kind: 'report', intervalUs: 8000 });
    expect(sessionPrecision([hid(4000), { ...right, precision: { kind: 'event' } }])).toEqual({
      kind: 'event',
    });
  });

  it('builds a row per metric with one value per column', () => {
    const rows = metricRows([left.before, left.after as StabilityMetrics]);
    expect(rows.map((r) => r.key)).toContain('edgeJitter');
    for (const r of rows) expect(r.values).toHaveLength(2);
    const empty = metricRows([null]);
    expect(empty.every((r) => r.values[0] === '—')).toBe(true);
  });
});

describe('previousFor', () => {
  const c = { profileKey: 'demo:dualsense', backend: 'demo' };
  const session = (id: number, backend: string, key = c.profileKey): HistorySession => ({
    id,
    createdAt: '2026-10-30T10:00:00Z',
    kind: 'stickStability',
    controllerName: 'DualSense (demo)',
    controllerKey: key,
    score: 50,
    summary: '',
    payload: {
      backend,
      precision: { kind: 'report', intervalUs: 4000 },
      sticks: { left: result(left) },
    },
  });

  it('compares only with the same backend', () => {
    expect(previousFor([], c).kind).toBe('none');
    expect(previousFor([session(1, 'demo')], c).kind).toBe('same');
    const other = previousFor([session(1, 'demo'), session(2, 'gilrs')], c);
    expect(other.kind).toBe('otherBackend');
    expect(other.kind === 'otherBackend' && other.backend).toBe('gilrs');
  });

  it('ignores other controllers and other kinds', () => {
    expect(previousFor([session(1, 'demo', 'hid:054c:0ce6')], c).kind).toBe('none');
    expect(previousFor([{ ...session(1, 'demo'), kind: 'buttonHealth' }], c).kind).toBe('none');
  });
});
