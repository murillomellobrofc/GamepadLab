//! Stick stability: how much an axis *value* shakes. Not to be confused with
//! the polling jitter in `gamepadlab-input`, which is about the *timing* of
//! reports. Three short captures per stick:
//!
//! * released (10 s): noise of each axis — standard deviation, peak to peak
//!   and how many times per second the value changes;
//! * a slow straight sweep from the centre to the edge and back: jumps and
//!   fast back-and-forth of the radius that should only rise, then only fall;
//! * held against the edge (5 s): fast variation of the radius.
//!
//! The thresholds are starting points chosen by GamepadLab from what the app
//! can resolve (one step of an 8-bit axis is 1/127.5 ≈ 0.8 % of the travel)
//! and from typical in-game deadzones. They are not taken from any standard;
//! tune them against real sticks.

pub use crate::precision::Precision;
use crate::profile::StickCalibration;
use crate::sample::Sample;
use crate::spikes::detect_spikes;
use crate::stats::{mean, median, percentile, std_dev};
use serde::{Deserialize, Serialize};

/// Changes smaller than this (travel) are float noise, not a new reading.
pub const CHANGE_EPS: f32 = 0.001;

/// Released, per axis, peak to peak: 0.02 is about 2.5 steps of an 8-bit
/// axis, above the one- or two-step flicker any digitised stick shows;
/// 0.05 is as large as a small in-game inner deadzone, so noise that big can
/// reach the game.
pub const REST_P2P_WARN: f32 = 0.02;
/// See [`REST_P2P_WARN`].
pub const REST_P2P_BAD: f32 = 0.05;
/// Released, per axis, standard deviation (same reasoning, about 1/3 of the
/// peak-to-peak limits for roughly normal noise).
pub const REST_STD_WARN: f32 = 0.006;
/// See [`REST_STD_WARN`].
pub const REST_STD_BAD: f32 = 0.015;
/// Released: a change counts as flicker when it moves more than one step of
/// an 8-bit axis (0.0078). Toggling between two neighbouring codes is normal
/// for any stick whose rest point falls between them, so it is only reported
/// (`changes_per_sec`), not graded.
pub const FLICKER_MIN: f32 = 0.01;
/// Released, flicker per second on one axis. A resting stick holds its
/// reading; constant jumping (common on new Hall effect and TMR modules) is
/// visible in testers. Small flicker is harmless behind a deadzone, so this
/// alone never makes the grade worse than "attention".
pub const REST_FLICKER_WARN: f32 = 20.0;

/// Slow sweep: a fast back-and-forth counts when the radius falls back this
/// much below the furthest point reached (above two-step flicker)…
pub const REVERSAL_MIN: f32 = 0.02;
/// …and comes back within this time. A hand correcting itself is far slower.
pub const REVERSAL_WINDOW_US: u64 = 40_000;
/// Fast back-and-forth movements for "attention" / "unstable".
pub const REVERSALS_WARN: u32 = 2;
/// See [`REVERSALS_WARN`].
pub const REVERSALS_BAD: u32 = 6;
/// Slow sweep: one report moving this much is a jump (a slow sweep moves well
/// under 1 % of the travel per report).
pub const SWEEP_JUMP: f32 = 0.06;
/// Jumps for "attention" / "unstable".
pub const JUMPS_WARN: u32 = 1;
/// See [`JUMPS_WARN`].
pub const JUMPS_BAD: u32 = 3;
/// The sweep only counts if it reached this radius…
pub const SWEEP_EDGE_MIN: f32 = 0.85;
/// …and took at least this long from the centre to the edge (faster, a
/// normal step between reports looks like a jump).
pub const SWEEP_MIN_OUTBOUND_US: u64 = 500_000;

/// Held at the edge: spread of the radius after removing the slow movement
/// of the hand (5-sample moving median), from the 1st to the 99th percentile
/// so one stray reading does not decide the grade. Same reasoning as at rest:
/// quantisation alone stays under about 1.5 steps (0.012).
pub const EDGE_JITTER_WARN: f32 = 0.02;
/// See [`EDGE_JITTER_WARN`].
pub const EDGE_JITTER_BAD: f32 = 0.05;
/// The edge hold only counts if the average radius reached this.
pub const EDGE_MIN: f32 = 0.85;
/// Readings before the stick first comes this close to its typical radius
/// at the edge (the end of the push) are left out of the hold.
pub const EDGE_SETTLE: f32 = 0.05;

/// The three captures of one stick (any of them may be empty if skipped).
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StabilityInput {
    pub rest: Vec<Sample>,
    pub sweep: Vec<Sample>,
    pub edge: Vec<Sample>,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AxisNoise {
    pub std: f32,
    pub p2p: f32,
    /// Every change of the value, per second.
    pub changes_per_sec: f32,
    /// Changes larger than [`FLICKER_MIN`], per second.
    pub flicker_per_sec: f32,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RestStability {
    pub samples: usize,
    pub duration_ms: f32,
    pub x: AxisNoise,
    pub y: AxisNoise,
    /// One-sample excursions, counted apart from the noise.
    pub spikes: usize,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SweepStability {
    pub samples: usize,
    pub duration_ms: f32,
    pub peak_radius: f32,
    pub outbound_ms: f32,
    pub reversals: u32,
    pub largest_reversal: f32,
    pub jumps: u32,
    pub largest_step: f32,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EdgeStability {
    pub samples: usize,
    pub duration_ms: f32,
    pub mean_radius: f32,
    /// Radius peak to peak, hand movement included.
    pub radius_p2p: f32,
    /// Radius spread (1st to 99th percentile) after removing the hand movement.
    pub jitter_p2p: f32,
    pub jitter_rms: f32,
    pub changes_per_sec: f32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum StabilityGrade {
    Stable,
    Warning,
    Unstable,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum StabilityReasonCode {
    /// Released: the value spreads (peak to peak or standard deviation).
    RestNoise,
    /// Released: the value keeps jumping by more than one step.
    RestFlicker,
    /// Released: one-sample spikes.
    RestSpikes,
    /// Slow sweep: fast back-and-forth.
    SweepReversals,
    /// Slow sweep: sudden steps.
    SweepJumps,
    /// Held at the edge: the radius shakes.
    EdgeJitter,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StabilityReason {
    pub code: StabilityReasonCode,
    pub grade: StabilityGrade,
    /// The measured value behind the reason (travel fraction, count or rate).
    pub value: f32,
}

/// Why a step could not be judged (it does not change the grade).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum StabilityNote {
    RestMissing,
    SweepMissing,
    SweepShort,
    SweepTooFast,
    EdgeMissing,
    EdgeNotReached,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StabilityMetrics {
    pub rest: Option<RestStability>,
    pub sweep: Option<SweepStability>,
    pub edge: Option<EdgeStability>,
    pub grade: StabilityGrade,
    pub reasons: Vec<StabilityReason>,
    pub notes: Vec<StabilityNote>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StabilityReport {
    pub precision: Precision,
    /// Raw readings.
    pub before: StabilityMetrics,
    /// The same readings through the active calibration, when there is one.
    pub after: Option<StabilityMetrics>,
}

fn finite(s: &[Sample]) -> Vec<Sample> {
    s.iter().copied().filter(Sample::is_finite).collect()
}

fn span_ms(s: &[Sample]) -> f32 {
    match (s.first(), s.last()) {
        (Some(a), Some(b)) => b.t.saturating_sub(a.t) as f32 / 1000.0,
        _ => 0.0,
    }
}

fn p2p(v: &[f32]) -> f32 {
    let hi = v.iter().copied().fold(f32::MIN, f32::max);
    let lo = v.iter().copied().fold(f32::MAX, f32::min);
    if v.is_empty() {
        0.0
    } else {
        hi - lo
    }
}

/// Changes larger than `min`, per second.
fn changes_per_sec(v: &[f32], duration_ms: f32, min: f32) -> f32 {
    if duration_ms <= 0.0 {
        return 0.0;
    }
    let n = v.windows(2).filter(|w| (w[1] - w[0]).abs() > min).count();
    n as f32 * 1000.0 / duration_ms
}

fn radius(s: &Sample) -> f32 {
    (s.x * s.x + s.y * s.y).sqrt()
}

fn level(value: f32, warn: f32, bad: f32) -> Option<StabilityGrade> {
    if value >= bad {
        Some(StabilityGrade::Unstable)
    } else if value >= warn {
        Some(StabilityGrade::Warning)
    } else {
        None
    }
}

pub fn analyze_rest(samples: &[Sample]) -> Option<RestStability> {
    let all = finite(samples);
    if all.len() < 10 {
        return None;
    }
    let spikes: std::collections::HashSet<usize> =
        detect_spikes(&all).events.iter().map(|e| e.index).collect();
    let s: Vec<Sample> = all
        .iter()
        .enumerate()
        .filter(|(i, _)| !spikes.contains(i))
        .map(|(_, p)| *p)
        .collect();
    let duration_ms = span_ms(&s);
    let axis = |v: Vec<f32>| AxisNoise {
        std: std_dev(&v),
        p2p: p2p(&v),
        changes_per_sec: changes_per_sec(&v, duration_ms, CHANGE_EPS),
        flicker_per_sec: changes_per_sec(&v, duration_ms, FLICKER_MIN),
    };
    Some(RestStability {
        samples: s.len(),
        duration_ms,
        x: axis(s.iter().map(|p| p.x).collect()),
        y: axis(s.iter().map(|p| p.y).collect()),
        spikes: spikes.len(),
    })
}

/// Counts dips of the radius against the direction of travel that come back
/// within [`REVERSAL_WINDOW_US`]; returns (count, largest dip).
fn reversals(s: &[Sample], rising: bool) -> (u32, f32) {
    let mut count = 0;
    let mut largest = 0.0f32;
    let mut best = if rising { f32::MIN } else { f32::MAX };
    // Start time and depth of the dip in progress.
    let mut dip: Option<(u64, f32)> = None;
    for p in s {
        let r = radius(p);
        let behind = if rising { best - r } else { r - best };
        if behind <= 0.0 {
            if let Some((start, depth)) = dip.take() {
                if depth >= REVERSAL_MIN && p.t.saturating_sub(start) <= REVERSAL_WINDOW_US {
                    count += 1;
                    largest = largest.max(depth);
                }
            }
            best = r;
        } else if behind > CHANGE_EPS {
            let d = dip.get_or_insert((p.t, 0.0));
            d.1 = d.1.max(behind);
        }
    }
    (count, largest)
}

pub fn analyze_sweep(samples: &[Sample]) -> Option<SweepStability> {
    let s = finite(samples);
    if s.len() < 10 {
        return None;
    }
    let (peak_i, peak_radius) = s.iter().map(radius).enumerate().fold(
        (0, 0.0f32),
        |acc, (i, r)| if r > acc.1 { (i, r) } else { acc },
    );
    let leave = s.iter().position(|p| radius(p) > 0.1).unwrap_or(0);
    let outbound_ms = s[peak_i].t.saturating_sub(s[leave].t) as f32 / 1000.0;
    let (out_n, out_max) = reversals(&s[..=peak_i], true);
    let (back_n, back_max) = reversals(&s[peak_i..], false);
    // Jumps: big steps between reports, a run of them is one event.
    let mut jumps = 0;
    let mut largest_step = 0.0f32;
    let mut in_jump = false;
    for w in s.windows(2) {
        let step = ((w[1].x - w[0].x).powi(2) + (w[1].y - w[0].y).powi(2)).sqrt();
        largest_step = largest_step.max(step);
        if step > SWEEP_JUMP {
            if !in_jump {
                jumps += 1;
            }
            in_jump = true;
        } else {
            in_jump = false;
        }
    }
    Some(SweepStability {
        samples: s.len(),
        duration_ms: span_ms(&s),
        peak_radius,
        outbound_ms,
        reversals: out_n + back_n,
        largest_reversal: out_max.max(back_max),
        jumps,
        largest_step,
    })
}

pub fn analyze_edge(samples: &[Sample]) -> Option<EdgeStability> {
    let mut s = finite(samples);
    let typical = median(&s.iter().map(radius).collect::<Vec<_>>());
    if let Some(start) = s.iter().position(|p| radius(p) >= typical - EDGE_SETTLE) {
        s.drain(..start);
    }
    if s.len() < 10 {
        return None;
    }
    let r: Vec<f32> = s.iter().map(radius).collect();
    // Residual against a 5-sample moving median: what is left once the slow
    // movement of the hand is taken out.
    let residual: Vec<f32> = (2..r.len() - 2)
        .map(|i| r[i] - median(&r[i - 2..=i + 2]))
        .collect();
    let duration_ms = span_ms(&s);
    let rms = (residual.iter().map(|v| v * v).sum::<f32>() / residual.len().max(1) as f32).sqrt();
    Some(EdgeStability {
        samples: s.len(),
        duration_ms,
        mean_radius: mean(&r),
        radius_p2p: p2p(&r),
        jitter_p2p: percentile(&residual, 0.99) - percentile(&residual, 0.01),
        jitter_rms: rms,
        changes_per_sec: changes_per_sec(&r, duration_ms, CHANGE_EPS),
    })
}

/// Grades the three steps of one stick.
pub fn analyze(input: &StabilityInput) -> StabilityMetrics {
    let rest = analyze_rest(&input.rest);
    let sweep = analyze_sweep(&input.sweep);
    let edge = analyze_edge(&input.edge);
    let mut reasons = Vec::new();
    let mut notes = Vec::new();
    let mut push = |code, grade: Option<StabilityGrade>, value| {
        if let Some(grade) = grade {
            reasons.push(StabilityReason { code, grade, value });
        }
    };

    match &rest {
        None => notes.push(StabilityNote::RestMissing),
        Some(r) => {
            let p = r.x.p2p.max(r.y.p2p);
            let sd = r.x.std.max(r.y.std);
            let noise =
                level(p, REST_P2P_WARN, REST_P2P_BAD).max(level(sd, REST_STD_WARN, REST_STD_BAD));
            push(StabilityReasonCode::RestNoise, noise, p);
            let ch = r.x.flicker_per_sec.max(r.y.flicker_per_sec);
            let flicker = (ch >= REST_FLICKER_WARN).then_some(StabilityGrade::Warning);
            push(StabilityReasonCode::RestFlicker, flicker, ch);
            let spikes = (r.spikes > 0).then_some(StabilityGrade::Warning);
            push(StabilityReasonCode::RestSpikes, spikes, r.spikes as f32);
        }
    }

    match &sweep {
        None => notes.push(StabilityNote::SweepMissing),
        Some(s) if s.peak_radius < SWEEP_EDGE_MIN => notes.push(StabilityNote::SweepShort),
        Some(s) if s.outbound_ms < SWEEP_MIN_OUTBOUND_US as f32 / 1000.0 => {
            notes.push(StabilityNote::SweepTooFast)
        }
        Some(s) => {
            let rev = level(
                s.reversals as f32,
                REVERSALS_WARN as f32,
                REVERSALS_BAD as f32,
            );
            push(StabilityReasonCode::SweepReversals, rev, s.reversals as f32);
            let jumps = level(s.jumps as f32, JUMPS_WARN as f32, JUMPS_BAD as f32);
            push(StabilityReasonCode::SweepJumps, jumps, s.jumps as f32);
        }
    }

    match &edge {
        None => notes.push(StabilityNote::EdgeMissing),
        Some(e) if e.mean_radius < EDGE_MIN => notes.push(StabilityNote::EdgeNotReached),
        Some(e) => {
            let j = level(e.jitter_p2p, EDGE_JITTER_WARN, EDGE_JITTER_BAD);
            push(StabilityReasonCode::EdgeJitter, j, e.jitter_p2p);
        }
    }

    let grade = reasons
        .iter()
        .map(|r| r.grade)
        .max()
        .unwrap_or(StabilityGrade::Stable);
    StabilityMetrics {
        rest,
        sweep,
        edge,
        grade,
        reasons,
        notes,
    }
}

/// Raw grade plus, with a calibration, the grade of the same readings
/// through it (the deadzone hides rest noise, the outer deadzone edge noise).
pub fn analyze_with(
    input: &StabilityInput,
    precision: Precision,
    calibration: Option<&StickCalibration>,
) -> StabilityReport {
    let after = calibration.map(|c| {
        let through = |v: &[Sample]| -> Vec<Sample> {
            v.iter()
                .map(|s| {
                    let o = c.apply(s.pos());
                    Sample::new(s.t, o.x, o.y)
                })
                .collect()
        };
        analyze(&StabilityInput {
            rest: through(&input.rest),
            sweep: through(&input.sweep),
            edge: through(&input.edge),
        })
    });
    StabilityReport {
        precision,
        before: analyze(input),
        after,
    }
}
