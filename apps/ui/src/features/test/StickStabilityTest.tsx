import { useEffect, useRef, useState } from 'react';
import { api, errorCode, errorMessage } from '@/api/client';
import type {
  CaptureSample,
  ControllerInfo,
  HealthPrecision,
  StabilityGrade,
  StabilityMetrics,
  StickSide,
  Vec2,
} from '@/api/types';
import { errorToast } from '@/app/bootstrap';
import { Segmented } from '@/app/controls';
import { Icon, type IconName } from '@/app/icons';
import { SaveToHistory } from '@/app/SaveToHistory';
import { formatDateTime, useT, type TFn, type TKey } from '@/i18n';
import { saveSession } from '@/lib/history';
import { useApp } from '@/state/app';
import { live } from '@/state/live';
import { useActiveProfile } from '@/state/profiles';
import ui from '@/styles/ui.module.css';
import { isEventBased } from './buttonHealth';
import { StabilityChart } from './StabilityChart';
import { StickScope } from './StickScope';
import css from './StickStabilityTest.module.css';
import {
  EDGE_IN,
  EDGE_MS,
  EDGE_OUT,
  REST_MOVED,
  REST_MS,
  STEPS,
  STILL_MS,
  SWEEP_EDGE,
  SWEEP_START,
  chartData,
  isStill,
  metricRows,
  previousFor,
  radius,
  reasonValue,
  sessionPrecision,
  stabilityScore,
  sweepTooFast,
  trackSweep,
  worstGrade,
  type Previous,
  type StabilityPayload,
  type StabilityStep,
  type StickResult,
} from './stickStability';

type Phase = 'setup' | 'running' | 'analyzing' | 'done';
type Choice = StickSide | 'both';
/** Live state of the step on screen (refreshed a few times per second). */
type View =
  | { step: 'rest'; state: 'settling' | 'measuring'; leftMs: number; moved: boolean }
  | { step: 'sweep'; r: number; peak: number; phase: string; retry: 'short' | 'fast' | null }
  | { step: 'edge'; state: 'reaching' | 'holding'; r: number; leftMs: number; lost: boolean };

const GRADE_ICON: Record<StabilityGrade, IconName> = {
  stable: 'check',
  warning: 'alert',
  unstable: 'x',
};
/** A reading that far from the rest point, for this long, is a real movement. */
const MOVED_FOR_MS = 120;

function precisionNote(t: TFn, p: HealthPrecision): string {
  return p.kind === 'report'
    ? t('test.stability.precisionReport', { ms: Math.max(1, Math.round(p.intervalUs / 1000)) })
    : t('test.stability.precisionEvent');
}

const stickLabel = (t: TFn, s: StickSide) => t(s === 'left' ? 'test.leftStick' : 'test.rightStick');

function readStick(id: string, side: StickSide): Vec2 | null {
  const e = live.get(id);
  return e ? (side === 'left' ? e.snapshot.leftStick : e.snapshot.rightStick) : null;
}

const firstView = (step: StabilityStep): View =>
  step === 'rest'
    ? { step, state: 'settling', leftMs: REST_MS, moved: false }
    : step === 'sweep'
      ? { step, r: 0, peak: 0, phase: 'waiting', retry: null }
      : { step, state: 'reaching', r: 0, leftMs: EDGE_MS, lost: false };

export function StickStabilityTest({ c }: { c: ControllerInfo }) {
  const t = useT();
  const announce = useApp((s) => s.announce);
  const lockNav = useApp((s) => s.lockNav);
  const toast = useApp((s) => s.toast);
  const profile = useActiveProfile();
  const [choice, setChoice] = useState<Choice>('both');
  const [phase, setPhase] = useState<Phase>('setup');
  const [queue, setQueue] = useState<StickSide[]>([]);
  const [stickIdx, setStickIdx] = useState(0);
  const [step, setStep] = useState<StabilityStep>('rest');
  const [view, setView] = useState<View>(firstView('rest'));
  const [results, setResults] = useState<Partial<Record<StickSide, StickResult>>>({});
  const [skipped, setSkipped] = useState<StickSide[]>([]);
  const [previous, setPrevious] = useState<Previous>({ kind: 'none' });
  const captures = useRef<Partial<Record<StabilityStep, CaptureSample[]>>>({});
  /** Set by the running step: what "measure now" / "done" do right now. */
  const manual = useRef<(() => void) | null>(null);
  const phaseRef = useRef(phase);
  useEffect(() => {
    phaseRef.current = phase;
  }, [phase]);

  const side = queue[stickIdx];
  const demo = (s: Parameters<typeof api.demoScenario>[0]) =>
    c.isDemo ? api.demoScenario(s).catch(() => {}) : Promise.resolve();
  const fail = (e: unknown) => toast(errorToast(errorCode(e), errorMessage(e)));
  const discard = () => api.captureDiscard().catch(() => {});

  const begin = (s: StabilityStep, stick: StickSide) => {
    setStep(s);
    setView(firstView(s));
    const name = stickLabel(t, stick).toLowerCase();
    announce(
      `${t('test.stability.stepOf', { i: STEPS.indexOf(s) + 1, total: STEPS.length })}: ${t(
        `test.stability.prompt.${s}`,
        { stick: name },
      )}`,
    );
  };

  const analyzeStick = async (s: StickSide) => {
    setPhase('analyzing');
    const cal = profile
      ? s === 'left'
        ? profile.calibration.leftStick
        : profile.calibration.rightStick
      : null;
    try {
      const report = await api.analyzeStability(s, cal);
      const chart = chartData(captures.current);
      setResults((r) => ({ ...r, [s]: { report, chart } }));
    } catch (e) {
      if (errorCode(e) === 'invalidInput') setSkipped((k) => [...k, s]);
      else fail(e);
    }
    captures.current = {};
    if (stickIdx + 1 < queue.length) {
      setStickIdx(stickIdx + 1);
      setPhase('running');
      begin('rest', queue[stickIdx + 1]);
    } else {
      void finish();
    }
  };

  const finish = async () => {
    void demo('showcase');
    setPhase('done');
    try {
      setPrevious(previousFor(await api.historyList(500), c));
    } catch {
      setPrevious({ kind: 'none' });
    }
  };

  /** Ends the current step, keeping `samples` when it produced any. */
  const nextStep = (samples: CaptureSample[] | null) => {
    if (samples) captures.current[step] = samples;
    const i = STEPS.indexOf(step);
    if (i + 1 < STEPS.length) begin(STEPS[i + 1], side);
    else void analyzeStick(side);
  };

  const skipStep = async () => {
    manual.current = null;
    await discard();
    nextStep(null);
  };

  const start = async () => {
    const order: StickSide[] = choice === 'both' ? ['left', 'right'] : [choice];
    setResults({});
    setSkipped([]);
    setPrevious({ kind: 'none' });
    captures.current = {};
    await api.captureClear().catch(() => {});
    setQueue(order);
    setStickIdx(0);
    setPhase('running');
    begin('rest', order[0]);
  };

  const cancel = () => {
    manual.current = null;
    void api.captureClear().catch(() => {});
    void demo('showcase');
    setPhase('setup');
  };

  // The stick moves the app otherwise: pause gamepad navigation; Esc cancels.
  const running = phase === 'running' || phase === 'analyzing';
  useEffect(() => {
    if (!running) return;
    const release = lockNav();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') cancel();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      release();
      window.removeEventListener('keydown', onKey);
    };
    // cancel only touches stable setters and the API
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [running]);

  // Leaving the screen mid-test drops the recording.
  useEffect(
    () => () => {
      if (phaseRef.current === 'running') {
        void api.captureClear().catch(() => {});
        if (c.isDemo) void api.demoScenario('showcase').catch(() => {});
      }
    },
    [c.id, c.isDemo],
  );

  // Rest: wait until the stick is still, then record 10 s. A real movement
  // (not a one-reading spike) starts the wait again.
  useEffect(() => {
    if (phase !== 'running' || step !== 'rest' || !side) return;
    let state: 'settling' | 'starting' | 'measuring' | 'done' = 'settling';
    let window_: { t: number; x: number; y: number }[] = [];
    let anchor: Vec2 = { x: 0, y: 0 };
    let started = 0;
    let movedSince: number | null = null;
    let alive = true;
    const measure = async () => {
      if (state !== 'settling') return;
      state = 'starting';
      const w = window_.length ? window_ : [{ t: 0, ...(readStick(c.id, side) ?? { x: 0, y: 0 }) }];
      anchor = {
        x: w.reduce((a, p) => a + p.x, 0) / w.length,
        y: w.reduce((a, p) => a + p.y, 0) / w.length,
      };
      try {
        await api.captureStart(c.id, 'stabilityRest', side);
      } catch (e) {
        fail(e);
        state = 'settling';
        return;
      }
      if (!alive) return;
      started = performance.now();
      state = 'measuring';
      setView({ step: 'rest', state: 'measuring', leftMs: REST_MS, moved: false });
      announce(t('test.stability.rest.measuring', { s: REST_MS / 1000 }));
    };
    manual.current = () => void measure();
    void demo('idle');
    const unsub = live.subscribe(() => {
      const p = readStick(c.id, side);
      if (!p) return;
      const now = performance.now();
      if (state === 'settling') {
        window_.push({ t: now, ...p });
        window_ = window_.filter((q) => now - q.t <= STILL_MS);
        if (now - window_[0].t >= STILL_MS * 0.8 && isStill(window_)) void measure();
      } else if (state === 'measuring') {
        const far = Math.hypot(p.x - anchor.x, p.y - anchor.y) > REST_MOVED;
        movedSince = far ? (movedSince ?? now) : null;
        if (movedSince !== null && now - movedSince >= MOVED_FOR_MS) {
          state = 'settling';
          window_ = [];
          movedSince = null;
          void discard();
          setView({ step: 'rest', state: 'settling', leftMs: REST_MS, moved: true });
          announce(t('test.stability.rest.moved'));
        }
      }
    });
    const timer = window.setInterval(async () => {
      if (state !== 'measuring') return;
      const left = REST_MS - (performance.now() - started);
      if (left > 0) {
        setView((v) => (v.step === 'rest' ? { ...v, leftMs: left } : v));
        return;
      }
      state = 'done';
      manual.current = null;
      try {
        const r = await api.captureStop();
        if (alive) nextStep(r.samples);
      } catch (e) {
        fail(e);
      }
    }, 100);
    return () => {
      alive = false;
      unsub();
      window.clearInterval(timer);
    };
    // nextStep/measure read the current render; the effect restarts per step
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase, step, side, c.id]);

  // Slow sweep: recording runs from the start of the step; it ends once the
  // stick went to the edge and rested back home. Too fast or not far enough
  // and it is asked again.
  useEffect(() => {
    if (phase !== 'running' || step !== 'sweep' || !side) return;
    let track = SWEEP_START;
    let alive = true;
    let busy = true;
    let shown = 0;
    const restart = async (retry: 'short' | 'fast') => {
      busy = true;
      track = SWEEP_START;
      await discard();
      if (!alive) return;
      setView({ step: 'sweep', r: 0, peak: 0, phase: 'waiting', retry });
      announce(t(`test.stability.sweep.${retry}`));
      void demo(side === 'left' ? 'sweepLeft' : 'sweepRight');
      await api.captureStart(c.id, 'stabilitySweep', side).catch(fail);
      busy = false;
    };
    const done = async () => {
      busy = true;
      manual.current = null;
      try {
        const r = await api.captureStop();
        if (alive) nextStep(r.samples);
      } catch (e) {
        fail(e);
      }
    };
    manual.current = () => {
      if (track.peak >= SWEEP_EDGE && !busy) void done();
    };
    void (async () => {
      await demo(side === 'left' ? 'sweepLeft' : 'sweepRight');
      await api.captureStart(c.id, 'stabilitySweep', side).catch(fail);
      busy = false;
    })();
    const unsub = live.subscribe(() => {
      if (busy) return;
      const p = readStick(c.id, side);
      if (!p) return;
      const now = performance.now();
      const r = radius(p);
      const next = trackSweep(track, r, now);
      if (next.phase === 'back' && track.phase === 'out')
        announce(t('test.stability.sweep.atEdge'));
      track = next;
      if (track.short) {
        void restart('short');
        return;
      }
      if (track.phase === 'done') {
        if (sweepTooFast(track)) void restart('fast');
        else void done();
        return;
      }
      if (now - shown > 60) {
        shown = now;
        setView((v) =>
          v.step === 'sweep' ? { ...v, r, peak: track.peak, phase: track.phase } : v,
        );
      }
    });
    return () => {
      alive = false;
      unsub();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase, step, side, c.id]);

  // Edge: the 5 s start once the stick is at the edge; letting go before the
  // end starts over.
  useEffect(() => {
    if (phase !== 'running' || step !== 'edge' || !side) return;
    let state: 'reaching' | 'starting' | 'holding' | 'done' = 'reaching';
    let started = 0;
    let alive = true;
    let shown = 0;
    void demo(side === 'left' ? 'edgeLeft' : 'edgeRight');
    const unsub = live.subscribe(() => {
      const p = readStick(c.id, side);
      if (!p) return;
      const r = radius(p);
      const now = performance.now();
      if (state === 'reaching' && r >= EDGE_IN) {
        state = 'starting';
        void api
          .captureStart(c.id, 'stabilityEdge', side)
          .then(() => {
            if (!alive) return;
            started = performance.now();
            state = 'holding';
            setView((v) => (v.step === 'edge' ? { ...v, state: 'holding', lost: false } : v));
            announce(t('test.stability.edge.holding', { s: EDGE_MS / 1000 }));
          })
          .catch((e) => {
            state = 'reaching';
            fail(e);
          });
      } else if (state === 'holding' && r < EDGE_OUT) {
        state = 'reaching';
        void discard();
        setView({ step: 'edge', state: 'reaching', r, leftMs: EDGE_MS, lost: true });
        announce(t('test.stability.edge.lost'));
      }
      if (now - shown > 60) {
        shown = now;
        setView((v) => (v.step === 'edge' ? { ...v, r } : v));
      }
    });
    const timer = window.setInterval(async () => {
      if (state !== 'holding') return;
      const left = EDGE_MS - (performance.now() - started);
      if (left > 0) {
        setView((v) => (v.step === 'edge' ? { ...v, leftMs: left } : v));
        return;
      }
      state = 'done';
      announce(t('test.stability.edge.release'));
      try {
        const r = await api.captureStop();
        if (alive) nextStep(r.samples);
      } catch (e) {
        fail(e);
      }
    }, 100);
    return () => {
      alive = false;
      unsub();
      window.clearInterval(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase, step, side, c.id]);

  if (phase === 'setup') {
    const lowPrecision = isEventBased(c);
    return (
      <section className={ui.panel} aria-labelledby="stability-title">
        <div className={ui.panelHead}>
          <h2 id="stability-title" className={ui.panelTitle}>
            {t('test.stability.title')}
          </h2>
        </div>
        <div className={css.setup}>
          <p className={css.text}>{t('test.stability.intro')}</p>
          <p className={css.note}>
            <Icon name="info" size={16} />
            {t('test.stability.notPolling')}
          </p>
          <p
            className={lowPrecision ? css.warn : css.note}
            role={lowPrecision ? 'alert' : undefined}
            data-testid="stability-precision"
          >
            <Icon name={lowPrecision ? 'alert' : 'info'} size={16} />
            {lowPrecision
              ? t('test.stability.precisionSystem', { backend: c.backend })
              : t('test.stability.precisionHid')}
          </p>
          {c.isDemo && <p className={ui.faint}>{t('test.stability.demoNote')}</p>}
          <ol className={css.plan}>
            {STEPS.map((s) => (
              <li key={s}>
                <b>{t(`test.stability.steps.${s}`)}</b> — {t(`test.stability.stepHint.${s}`)}
              </li>
            ))}
          </ol>
          <Segmented<Choice>
            label={t('test.stability.which')}
            value={choice}
            onChange={setChoice}
            options={[
              { value: 'left', label: t('test.leftStick') },
              { value: 'right', label: t('test.rightStick') },
              { value: 'both', label: t('test.stability.both') },
            ]}
          />
          <p className={ui.muted}>{t('test.stability.navPaused')}</p>
          <button
            type="button"
            className={`${ui.btn} ${ui.primary}`}
            onClick={() => void start()}
            data-testid="stability-start"
          >
            <Icon name="play" size={16} /> {t('test.stability.start')}
          </button>
        </div>
      </section>
    );
  }

  if (phase === 'done') {
    const done = Object.entries(results) as [StickSide, StickResult][];
    const precision = sessionPrecision(done.map(([, r]) => r.report));
    const grades = done.map(([, r]) => r.report.before.grade);
    const summary = done.length
      ? done
          .map(
            ([s, r]) =>
              `${stickLabel(t, s)}: ${t(`test.stability.grades.${r.report.before.grade}`)}`,
          )
          .join(' · ')
      : t('test.stability.nothing');
    const payload: StabilityPayload = { backend: c.backend, precision, sticks: results };
    return (
      <section
        className={ui.panel}
        aria-labelledby="stability-result"
        data-testid="stability-result"
      >
        <div className={ui.panelHead}>
          <h2 id="stability-result" className={ui.panelTitle}>
            {t('test.stability.resultTitle')}
          </h2>
        </div>
        <p className={css.summary} data-grade={grades.length ? worstGrade(grades) : undefined}>
          {summary}
        </p>
        {done.length > 0 && (
          <p className={precision.kind === 'event' ? css.warn : css.note}>
            <Icon name={precision.kind === 'event' ? 'alert' : 'info'} size={16} />
            {precisionNote(t, precision)}
          </p>
        )}
        <PreviousNote previous={previous} backend={c.backend} />
        {skipped.map((s) => (
          <p key={s} className={ui.muted}>
            {t('test.stability.stickSkipped', { stick: stickLabel(t, s) })}
          </p>
        ))}
        <div className={css.cards}>
          {done.map(([s, r]) => (
            <StickCard
              key={s}
              side={s}
              result={r}
              previous={previous.kind === 'same' ? previous.payload.sticks[s] : undefined}
              previousDate={previous.kind === 'same' ? previous.session.createdAt : undefined}
            />
          ))}
        </div>
        <div className={css.actions}>
          {done.length > 0 && (
            <SaveToHistory
              label={t('test.stability.save')}
              onSave={() =>
                saveSession(
                  c,
                  'stickStability',
                  stabilityScore(results),
                  summary,
                  payload as unknown as Record<string, unknown>,
                )
              }
            />
          )}
          <button type="button" className={ui.btn} onClick={() => setPhase('setup')}>
            <Icon name="refresh" size={16} /> {t('test.stability.restart')}
          </button>
        </div>
      </section>
    );
  }

  const name = stickLabel(t, side ?? 'left').toLowerCase();
  const stepNo = STEPS.indexOf(step) + 1;
  return (
    <div className={css.layout}>
      <section className={`${ui.panel} ${css.prompt}`} aria-labelledby="stability-step">
        <span className={css.step}>
          {queue.length > 1 &&
            `${t('test.stability.stickOf', { i: stickIdx + 1, total: queue.length })} · `}
          {t('test.stability.stepOf', { i: stepNo, total: STEPS.length })}
        </span>
        {phase === 'analyzing' ? (
          <h2 id="stability-step" className={css.ask} role="status">
            {t('test.stability.analyzing')}
          </h2>
        ) : (
          <>
            <h2 id="stability-step" className={css.ask}>
              {t(`test.stability.prompt.${step}`, { stick: name })}
            </h2>
            <p className={css.hint}>{t(`test.stability.hint.${step}`)}</p>
            <StepBody view={view} />
            <div className={css.actions}>
              {view.step === 'rest' && view.state === 'settling' && (
                <button type="button" className={ui.btn} onClick={() => manual.current?.()}>
                  {t('test.stability.rest.now')}
                </button>
              )}
              {view.step === 'sweep' && (
                <button
                  type="button"
                  className={ui.btn}
                  disabled={view.peak < SWEEP_EDGE}
                  onClick={() => manual.current?.()}
                >
                  <Icon name="check" size={16} /> {t('test.stability.sweep.done')}
                </button>
              )}
              <button type="button" className={ui.btn} onClick={() => void skipStep()}>
                {t('test.stability.skip')}
              </button>
              <button type="button" className={`${ui.btn} ${ui.ghost}`} onClick={cancel}>
                {t('test.stability.cancel')}
              </button>
            </div>
          </>
        )}
      </section>
      <section className={`${ui.panel} ${css.scope}`} aria-label={stickLabel(t, side ?? 'left')}>
        {side && <StickScope id={c.id} side={side} />}
      </section>
    </div>
  );
}

function StepBody({ view }: { view: View }) {
  const t = useT();
  if (view.step === 'rest') {
    const pct = Math.round((1 - view.leftMs / REST_MS) * 100);
    return (
      <>
        <p className={css.status} role="status" aria-live="polite">
          {view.state === 'settling'
            ? t(view.moved ? 'test.stability.rest.moved' : 'test.stability.rest.settling')
            : t('test.stability.rest.left', { s: Math.ceil(view.leftMs / 1000) })}
        </p>
        <Bar label={t('test.stability.rest.progress')} pct={view.state === 'measuring' ? pct : 0} />
      </>
    );
  }
  if (view.step === 'sweep') {
    const pos = Math.round(Math.min(1, view.r) * 100);
    const peak = Math.round(Math.min(1, view.peak) * 100);
    return (
      <>
        <p className={css.status} role="status" aria-live="polite">
          {view.retry
            ? t(`test.stability.sweep.${view.retry}`)
            : view.phase === 'back'
              ? t('test.stability.sweep.atEdge')
              : view.phase === 'out'
                ? t('test.stability.sweep.going')
                : t('test.stability.sweep.waiting')}
        </p>
        <div
          className={css.track}
          role="meter"
          aria-label={t('test.stability.sweep.position')}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={pos}
          aria-valuetext={t('test.stability.sweep.positionText', { pos, peak })}
          data-edge={view.peak >= SWEEP_EDGE || undefined}
        >
          <span className={css.fill} style={{ width: `${pos}%` }} />
          <span className={css.peak} style={{ left: `${peak}%` }} />
          <span className={css.goal} style={{ left: `${SWEEP_EDGE * 100}%` }} />
        </div>
        <p className={css.readout} aria-hidden="true">
          {t('test.stability.sweep.positionText', { pos, peak })}
        </p>
      </>
    );
  }
  const pct = Math.round((1 - view.leftMs / EDGE_MS) * 100);
  const pos = Math.round(Math.min(1, view.r) * 100);
  return (
    <>
      <p className={css.status} role="status" aria-live="polite">
        {view.state === 'holding'
          ? t('test.stability.edge.left', { s: Math.ceil(view.leftMs / 1000) })
          : t(view.lost ? 'test.stability.edge.lost' : 'test.stability.edge.reaching', {
              pct: Math.round(EDGE_IN * 100),
            })}
      </p>
      <Bar label={t('test.stability.edge.progress')} pct={view.state === 'holding' ? pct : 0} />
      <p className={css.readout}>{t('test.stability.edge.position', { pos })}</p>
    </>
  );
}

function Bar({ label, pct }: { label: string; pct: number }) {
  return (
    <div
      className={css.bar}
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={pct}
      data-full={pct >= 100 || undefined}
    >
      <span style={{ width: `${pct}%` }} />
    </div>
  );
}

function PreviousNote({ previous, backend }: { previous: Previous; backend: string }) {
  const t = useT();
  if (previous.kind === 'none') return null;
  if (previous.kind === 'otherBackend')
    return (
      <p className={css.note} data-testid="stability-previous">
        <Icon name="info" size={16} />
        {t('test.stability.previousOther', {
          date: formatDateTime(previous.session.createdAt),
          then: previous.backend,
          now: backend,
        })}
      </p>
    );
  return (
    <p className={css.note} data-testid="stability-previous">
      <Icon name="history" size={16} />
      {t('test.stability.previousSame', { date: formatDateTime(previous.session.createdAt) })}
    </p>
  );
}

function StickCard({
  side,
  result,
  previous,
  previousDate,
}: {
  side: StickSide;
  result: StickResult;
  previous?: StickResult;
  previousDate?: string;
}) {
  const t = useT();
  const { before, after } = result.report;
  const columns: { label: string; m: StabilityMetrics | null | undefined }[] = [
    { label: t('test.stability.columns.raw'), m: before },
  ];
  if (after) columns.push({ label: t('test.stability.columns.calibrated'), m: after });
  if (previous && previousDate)
    columns.push({
      label: t('test.stability.columns.previous', { date: formatDateTime(previousDate) }),
      m: previous.report.before,
    });
  const rows = metricRows(columns.map((c) => c.m));
  return (
    <article className={css.card} data-grade={before.grade} data-testid={`stability-card-${side}`}>
      <div className={css.cardHead}>
        <h3 className={css.cardName}>{stickLabel(t, side)}</h3>
        <span className={css.badge} data-grade={before.grade}>
          <Icon name={GRADE_ICON[before.grade]} size={14} />
          {t(`test.stability.grades.${before.grade}`)}
        </span>
      </div>
      {previous && (
        <p className={ui.muted}>
          {t('test.stability.previousGrade', {
            then: t(`test.stability.grades.${previous.report.before.grade}`),
            now: t(`test.stability.grades.${before.grade}`),
          })}
        </p>
      )}
      <ReasonList m={before} />
      {after && after.grade !== before.grade && (
        <p className={css.after}>
          {t('test.stability.afterGrade', { grade: t(`test.stability.grades.${after.grade}`) })}
        </p>
      )}
      <StabilityChart data={result.chart} />
      <table className={`${ui.table} ${css.table}`}>
        <caption className={css.caption}>{t('test.stability.metricsTitle')}</caption>
        <thead>
          <tr>
            <th scope="col">{t('test.stability.columns.metric')}</th>
            {columns.map((c) => (
              <th key={c.label} scope="col">
                {c.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.key}>
              <th scope="row">{t(`test.stability.metrics.${r.key}` as TKey)}</th>
              {r.values.map((v, i) => (
                <td key={columns[i].label}>{v}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      {after && <p className={ui.faint}>{t('test.stability.calibratedHint')}</p>}
    </article>
  );
}

/** Reasons and notes of one stick, also used by the printed report. */
export function ReasonList({ m }: { m: StabilityMetrics }) {
  const t = useT();
  return (
    <>
      {m.reasons.length ? (
        <ul className={css.reasons}>
          {m.reasons.map((r) => (
            <li key={r.code} data-grade={r.grade}>
              {t(`test.stability.reasons.${r.code}`, { value: reasonValue(r.code, r.value) })}
            </li>
          ))}
        </ul>
      ) : (
        <p className={css.ok}>{t('test.stability.noIssues')}</p>
      )}
      {m.notes.length > 0 && (
        <ul className={css.notes}>
          {m.notes.map((n) => (
            <li key={n}>{t(`test.stability.notes.${n}`)}</li>
          ))}
        </ul>
      )}
    </>
  );
}
