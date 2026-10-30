//! How finely a recording sees the input: every hardware report (HID) or only
//! the state changes the operating system passes on (gilrs).

use serde::{Deserialize, Serialize};

/// How finely the source sees changes.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum Precision {
    /// Every input report is seen (HID): glitches shorter than one report
    /// interval are still invisible.
    Report { interval_us: u32 },
    /// Only state changes reported by the system API, at its polling rate:
    /// fast chatter can be missed entirely.
    Event,
}
