//! Stick stability against the fixtures in `fixtures/stick_stability/` (one
//! JSON per symptom: a stable stick, noise at rest, back-and-forth during the
//! slow sweep, jumps in the sweep and shaking only at the edge) and a few
//! edge cases.

use gamepadlab_calibration::profile::StickCalibration;
use gamepadlab_calibration::sample::Sample;
use gamepadlab_calibration::stick_stability::*;
use serde_json::Value;
use std::path::PathBuf;

fn fixtures() -> Vec<(String, Value)> {
    let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/stick_stability");
    let mut out: Vec<(String, Value)> = std::fs::read_dir(&dir)
        .expect("fixtures/stick_stability exists")
        .map(|e| e.unwrap().path())
        .filter(|p| p.extension().is_some_and(|x| x == "json"))
        .map(|p| {
            let name = p.file_name().unwrap().to_string_lossy().into_owned();
            let text = std::fs::read_to_string(&p).unwrap();
            (name, serde_json::from_str(&text).unwrap())
        })
        .collect();
    out.sort_by(|a, b| a.0.cmp(&b.0));
    out
}

fn input(fx: &Value) -> StabilityInput {
    serde_json::from_value(fx["input"].clone()).unwrap()
}

#[test]
fn every_fixture_gets_the_expected_grade_and_reasons() {
    let all = fixtures();
    assert!(
        all.len() >= 5,
        "expected the five symptom fixtures, got {}",
        all.len()
    );
    for (name, fx) in all {
        let precision: Precision = serde_json::from_value(fx["precision"].clone()).unwrap();
        let report = analyze_with(&input(&fx), precision, None);
        assert_eq!(report.precision, precision);
        assert!(report.after.is_none());
        let got = serde_json::to_value(&report.before).unwrap();
        let want = &fx["expect"];
        assert_eq!(
            got["grade"], want["grade"],
            "{name}: grade: {:#}",
            got["reasons"]
        );
        let reasons: Vec<(Value, Value)> = got["reasons"]
            .as_array()
            .unwrap()
            .iter()
            .map(|r| (r["code"].clone(), r["grade"].clone()))
            .collect();
        let want_reasons: Vec<(Value, Value)> = want["reasons"]
            .as_array()
            .unwrap()
            .iter()
            .map(|r| (r[0].clone(), r[1].clone()))
            .collect();
        assert_eq!(reasons, want_reasons, "{name}: reasons: {got:#}");
        assert_eq!(got["notes"], want["notes"], "{name}: notes");
        if let Some(metrics) = want["metrics"].as_object() {
            for (path, v) in metrics {
                let actual = path.split('.').fold(&got, |acc, k| &acc[k]);
                assert_eq!(actual, v, "{name}: metric {path}");
            }
        }
    }
}

#[test]
fn the_stable_fixture_stays_well_inside_the_limits() {
    let fx = fixtures()
        .into_iter()
        .find(|f| f.0 == "stable.json")
        .unwrap()
        .1;
    let m = analyze(&input(&fx));
    let rest = m.rest.unwrap();
    assert!(
        rest.duration_ms > 9_900.0,
        "a 10 s capture: {}",
        rest.duration_ms
    );
    assert!(rest.x.p2p < REST_P2P_WARN && rest.y.p2p < REST_P2P_WARN);
    assert!(rest.x.std < REST_STD_WARN && rest.y.std < REST_STD_WARN);
    let sweep = m.sweep.unwrap();
    assert!(sweep.peak_radius > SWEEP_EDGE_MIN);
    assert_eq!((sweep.reversals, sweep.jumps), (0, 0));
    let edge = m.edge.unwrap();
    assert!(edge.mean_radius > EDGE_MIN);
    assert!(edge.jitter_p2p < EDGE_JITTER_WARN, "{}", edge.jitter_p2p);
    // The hand drifts a little, the jitter measure leaves that out.
    assert!(edge.radius_p2p > edge.jitter_p2p);
}

#[test]
fn the_calibration_hides_rest_noise_behind_the_deadzone() {
    let fx = fixtures()
        .into_iter()
        .find(|f| f.0 == "noisy_rest.json")
        .unwrap()
        .1;
    let cal = StickCalibration {
        inner_deadzone: 0.08,
        ..StickCalibration::default()
    };
    let report = analyze_with(
        &input(&fx),
        Precision::Report { interval_us: 8000 },
        Some(&cal),
    );
    assert_eq!(report.before.grade, StabilityGrade::Unstable);
    let after = report.after.unwrap();
    let rest = after.rest.unwrap();
    assert!(
        rest.x.p2p < REST_P2P_WARN,
        "after the deadzone: {}",
        rest.x.p2p
    );
    assert!(
        !after
            .reasons
            .iter()
            .any(|r| r.code == StabilityReasonCode::RestNoise),
        "{:?}",
        after.reasons
    );
}

fn line(n: usize, dt: u64, f: impl Fn(usize) -> (f32, f32)) -> Vec<Sample> {
    (0..n)
        .map(|i| {
            let (x, y) = f(i);
            Sample::new(i as u64 * dt, x, y)
        })
        .collect()
}

#[test]
fn skipped_or_incomplete_steps_become_notes_not_reasons() {
    let m = analyze(&StabilityInput::default());
    assert_eq!(m.grade, StabilityGrade::Stable);
    assert!(m.reasons.is_empty());
    assert_eq!(
        m.notes,
        vec![
            StabilityNote::RestMissing,
            StabilityNote::SweepMissing,
            StabilityNote::EdgeMissing
        ]
    );

    // Only half way to the edge, and an edge hold at 60 %.
    let short = line(200, 8000, |i| ((i as f32 / 200.0) * 0.5, 0.0));
    let low_edge = line(200, 8000, |_| (0.6, 0.0));
    let m = analyze(&StabilityInput {
        rest: vec![],
        sweep: short,
        edge: low_edge,
    });
    assert_eq!(
        m.notes,
        vec![
            StabilityNote::RestMissing,
            StabilityNote::SweepShort,
            StabilityNote::EdgeNotReached
        ]
    );

    // To the edge in 160 ms: too fast to judge jumps.
    let fast = line(40, 8000, |i| ((i as f32 / 20.0).min(1.0), 0.0));
    let m = analyze(&StabilityInput {
        sweep: fast,
        ..StabilityInput::default()
    });
    assert!(
        m.notes.contains(&StabilityNote::SweepTooFast),
        "{:?}",
        m.notes
    );
    assert!(m.reasons.is_empty());
}

#[test]
fn a_slow_hand_correction_is_not_a_reversal() {
    // Out to 0.6, back to 0.5 over 200 ms, then on to the edge.
    let mut r = Vec::new();
    for i in 0..150 {
        r.push(i as f32 * 0.004);
    }
    for i in 0..25 {
        r.push(0.6 - i as f32 * 0.004);
    }
    for i in 0..130 {
        r.push(0.5 + i as f32 * 0.004);
    }
    let sweep = line(r.len(), 8000, |i| (r[i].min(1.0), 0.0));
    let s = analyze_sweep(&sweep).unwrap();
    assert_eq!(s.reversals, 0);
    assert_eq!(s.jumps, 0);
}

#[test]
fn a_one_sample_glitch_at_the_edge_does_not_decide_the_grade() {
    let mut edge = line(625, 8000, |i| (if i % 2 == 0 { 0.98 } else { 0.984 }, 0.0));
    edge[300].x = 0.85;
    let e = analyze_edge(&edge).unwrap();
    assert!(e.jitter_p2p < EDGE_JITTER_WARN, "{}", e.jitter_p2p);
    assert!(e.radius_p2p > 0.1);
}

#[test]
fn the_end_of_the_push_is_not_part_of_the_edge_hold() {
    // 100 ms ramping up from 50 %, then a steady hold.
    let edge = line(650, 8000, |i| {
        let r = if i < 12 { 0.5 + i as f32 * 0.04 } else { 0.98 };
        (r, 0.0)
    });
    let e = analyze_edge(&edge).unwrap();
    assert_eq!(e.samples, 650 - 11);
    assert!(e.radius_p2p < 0.05, "{}", e.radius_p2p);
    assert!(e.mean_radius > 0.97);
}

#[test]
fn non_finite_readings_are_ignored() {
    let mut rest = line(100, 8000, |_| (0.0, 0.0));
    rest[10].x = f32::NAN;
    let r = analyze_rest(&rest).unwrap();
    assert_eq!(r.samples, 99);
    assert_eq!(r.x.p2p, 0.0);
}

#[test]
fn reports_serialize_in_camel_case_for_the_ui() {
    let report = analyze_with(
        &StabilityInput::default(),
        Precision::Event,
        Some(&StickCalibration::default()),
    );
    let v = serde_json::to_value(&report).unwrap();
    assert_eq!(v["precision"]["kind"], "event");
    assert_eq!(v["before"]["grade"], "stable");
    assert_eq!(v["before"]["notes"][0], "restMissing");
    assert!(v["after"].is_object());
}

#[test]
fn one_step_toggling_at_rest_is_reported_but_not_graded() {
    // An 8-bit axis whose rest point falls between two codes.
    let step = 1.0 / 127.5;
    let rest = line(1250, 8000, |i| {
        (0.0039 + if i % 2 == 0 { 0.0 } else { step }, 0.0)
    });
    let m = analyze(&StabilityInput {
        rest,
        ..StabilityInput::default()
    });
    let r = m.rest.unwrap();
    assert!(r.x.changes_per_sec > 100.0, "{}", r.x.changes_per_sec);
    assert_eq!(r.x.flicker_per_sec, 0.0);
    assert!(m.reasons.is_empty(), "{:?}", m.reasons);
}
