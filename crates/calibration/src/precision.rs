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

impl Precision {
    /// The coarser of two: event-based wins, else the longer report interval.
    /// Used when one result is built from several recordings.
    pub fn coarsest(self, other: Precision) -> Precision {
        match (self, other) {
            (Precision::Report { interval_us: a }, Precision::Report { interval_us: b }) => {
                Precision::Report {
                    interval_us: a.max(b),
                }
            }
            _ => Precision::Event,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_coarsest_precision_wins() {
        let hid = |us| Precision::Report { interval_us: us };
        assert_eq!(hid(4000).coarsest(hid(8000)), hid(8000));
        assert_eq!(hid(4000).coarsest(Precision::Event), Precision::Event);
        assert_eq!(Precision::Event.coarsest(hid(1000)), Precision::Event);
    }

    #[test]
    fn serializes_with_a_kind_tag() {
        let v = serde_json::to_value(Precision::Report { interval_us: 4000 }).unwrap();
        assert_eq!(
            v,
            serde_json::json!({ "kind": "report", "intervalUs": 4000 })
        );
    }
}
