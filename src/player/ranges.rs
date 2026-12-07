//! Merged review ranges: one HLS manifest per continuous stretch of a day.
//!
//! Frigate builds a manifest per requested range, so twenty events in one hour must share one
//! request, not twenty. Every event is expanded by [`Options::pad`] on both sides, ranges whose
//! gap is no wider than [`Options::max_gap`] become one, and the result is clamped to the recorded
//! spans: a range that reaches past the last recording asks nginx-vod for segments that do not
//! exist, and the player fails instead of starting late.
//!
//! Three rules matter most:
//!
//! - The pad never crosses a recording gap. It is applied inside the span an event overlaps, never
//!   into the hole after it, because there is no file there to play.
//! - An open event (`end_time == None`) ends at [`Options::now`], and the span clamp then trims it
//!   to what has actually been recorded. A recording that lags a few seconds behind the wall clock
//!   therefore cannot produce a range into the future, and an in-progress event still merges with
//!   its neighbours.
//! - A merged range never grows past [`Options::max_length`]: a manifest is capped at
//!   `NGINX_VOD_MAX_CLIPS`, so a long cluster of events becomes two or three ranges instead of one
//!   request that answers 500. The cap refuses a merge; it never cuts a range at an artificial
//!   offset, so both ends of every range stay on recorded time.
//!
//! The TypeScript mirror is `resources/js/lib/ranges.ts`; both implementations are tested against
//! the same fixture (`tests/fixtures/ranges-cases.json`), so a browser decision and a server
//! decision on the same events cannot disagree.

use crate::player::timeline::{self, Range, Span};

/// Four seconds on each side: enough to see the approach and the exit of a short event.
pub const PAD_SECONDS: f64 = 4.0;

/// Gaps of twenty seconds or less are not worth a second manifest.
pub const MAX_GAP_SECONDS: f64 = 20.0;

/// The same two-hour ceiling as a single timeline window (see `timeline::MAX_WINDOW_SECONDS`).
pub const MAX_RANGE_SECONDS: f64 = timeline::MAX_WINDOW_SECONDS;

/// One event as the merge sees it. `end_time` is `None` while the event is still in progress.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Occurrence {
    pub start_time: f64,
    pub end_time: Option<f64>,
}

/// The merge knobs, explicit so tests and the TypeScript mirror pin the same numbers.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Options {
    pub pad: f64,
    pub max_gap: f64,
    pub max_length: f64,
    /// The wall clock for open events, in epoch seconds.
    pub now: f64,
}

impl Options {
    /// The production defaults, with `now` supplied by the caller.
    pub fn at(now: f64) -> Self {
        Self {
            pad: PAD_SECONDS,
            max_gap: MAX_GAP_SECONDS,
            max_length: MAX_RANGE_SECONDS,
            now,
        }
    }
}

/// Sorted, disjoint, coverage-clamped ranges for the events. Empty when nothing is recorded.
pub fn merge(occurrences: &[Occurrence], spans: &[Span], options: Options) -> Vec<Range> {
    let pad = options.pad.max(0.0);
    let max_gap = options.max_gap.max(0.0);
    let max_length = options.max_length.max(0.0);
    let mut pieces = Vec::new();

    for occurrence in occurrences {
        let start = occurrence.start_time;
        let end = occurrence.end_time.unwrap_or(options.now);

        if !(start.is_finite() && end.is_finite()) || end < start {
            continue;
        }

        // Each span contributes the part of the event that is actually recorded, padded but never
        // pushed into the surrounding hole.
        for span in spans {
            let from = start.max(span.start_time);
            let to = end.min(span.end_time);

            if !(from.is_finite() && to.is_finite()) || to < from {
                continue;
            }

            pieces.push(Range {
                start: (from - pad).max(span.start_time),
                end: (to + pad).min(span.end_time),
            });
        }
    }

    // Total order: the input order never reaches the output.
    pieces.sort_by(|left, right| {
        left.start
            .total_cmp(&right.start)
            .then_with(|| left.end.total_cmp(&right.end))
    });

    let mut merged: Vec<Range> = Vec::with_capacity(pieces.len());

    for piece in pieces {
        match merged.last_mut() {
            Some(last) if piece.start <= last.end + max_gap && piece.end.max(last.end) - last.start <= max_length => {
                last.end = last.end.max(piece.end);
            }
            _ => merged.push(piece),
        }
    }

    merged
}

/// The index of the range that contains `t`, if any. A time in a hole matches nothing.
pub fn locate(ranges: &[Range], t: f64) -> Option<usize> {
    if !t.is_finite() {
        return None;
    }

    ranges.iter().position(|range| t >= range.start && t <= range.end)
}

#[cfg(test)]
mod tests {
    use serde::Deserialize;

    use super::*;

    /// The cases shared with `resources/js/lib/ranges.test.ts`. Both suites read this file, so the
    /// Rust and the browser merge are proven on identical input.
    const CASES: &str = include_str!("../../tests/fixtures/ranges-cases.json");

    #[derive(Deserialize)]
    struct Fixture {
        name: String,
        #[serde(default)]
        events: Vec<FixtureEvent>,
        #[serde(default)]
        spans: Vec<FixtureSpan>,
        options: FixtureOptions,
        expected: Vec<FixtureRange>,
    }

    #[derive(Deserialize)]
    struct FixtureEvent {
        start: f64,
        end: Option<f64>,
    }

    #[derive(Deserialize)]
    struct FixtureSpan {
        start: f64,
        end: f64,
    }

    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct FixtureOptions {
        pad: f64,
        max_gap: f64,
        max_length: f64,
        now: f64,
    }

    #[derive(Deserialize)]
    struct FixtureRange {
        start: f64,
        end: f64,
    }

    fn span(start: f64, end: f64) -> Span {
        Span {
            start_time: start,
            end_time: end,
            streams: vec!["main".to_owned()],
        }
    }

    #[test]
    fn the_shared_fixture_matches_the_rust_merge() {
        let cases: Vec<Fixture> = serde_json::from_str(CASES).expect("the ranges fixture parses");
        assert!(!cases.is_empty());

        for case in cases {
            let events: Vec<_> = case
                .events
                .iter()
                .map(|event| Occurrence {
                    start_time: event.start,
                    end_time: event.end,
                })
                .collect();
            let spans: Vec<_> = case.spans.iter().map(|bounds| span(bounds.start, bounds.end)).collect();
            let options = Options {
                pad: case.options.pad,
                max_gap: case.options.max_gap,
                max_length: case.options.max_length,
                now: case.options.now,
            };

            let merged = merge(&events, &spans, options);

            assert_eq!(
                merged,
                case.expected
                    .iter()
                    .map(|range| Range {
                        start: range.start,
                        end: range.end,
                    })
                    .collect::<Vec<_>>(),
                "case `{}`",
                case.name
            );
        }
    }

    #[test]
    fn a_gap_wider_than_the_limit_is_two_manifests_not_one_broken_one() {
        let spans = vec![span(0.0, 1_000.0)];
        let events = vec![
            Occurrence {
                start_time: 100.0,
                end_time: Some(110.0),
            },
            Occurrence {
                start_time: 200.0,
                end_time: Some(210.0),
            },
        ];

        let merged = merge(&events, &spans, Options::at(0.0));

        assert_eq!(merged.len(), 2);
        assert!(
            merged
                .windows(2)
                .all(|pair| pair[1].start - pair[0].end > MAX_GAP_SECONDS)
        );
    }

    #[test]
    fn the_result_is_sorted_and_free_of_duplicates_whatever_the_input_order() {
        let spans = vec![span(0.0, 1_000.0)];
        let events = vec![
            Occurrence {
                start_time: 200.0,
                end_time: Some(210.0),
            },
            Occurrence {
                start_time: 100.0,
                end_time: Some(110.0),
            },
            Occurrence {
                start_time: 100.0,
                end_time: Some(110.0),
            },
        ];

        let merged = merge(&events, &spans, Options::at(0.0));

        assert_eq!(
            merged,
            vec![
                Range {
                    start: 96.0,
                    end: 114.0
                },
                Range {
                    start: 196.0,
                    end: 214.0
                },
            ]
        );
    }

    #[test]
    fn an_unordered_span_list_still_merges_deterministically() {
        let mut spans = vec![span(300.0, 400.0), span(0.0, 100.0)];
        spans.reverse();
        let events = vec![Occurrence {
            start_time: 50.0,
            end_time: Some(60.0),
        }];

        assert_eq!(
            merge(&events, &spans, Options::at(0.0)),
            vec![Range { start: 46.0, end: 64.0 }]
        );
    }

    #[test]
    fn non_finite_times_are_ignored_instead_of_poisoning_the_sort() {
        let spans = vec![span(0.0, 1_000.0)];
        let events = vec![
            Occurrence {
                start_time: f64::NAN,
                end_time: Some(10.0),
            },
            Occurrence {
                start_time: 100.0,
                end_time: Some(f64::INFINITY),
            },
            Occurrence {
                start_time: 200.0,
                end_time: Some(150.0),
            },
            Occurrence {
                start_time: 300.0,
                end_time: Some(310.0),
            },
        ];

        assert_eq!(
            merge(&events, &spans, Options::at(0.0)),
            vec![Range {
                start: 296.0,
                end: 314.0
            }]
        );
    }

    #[test]
    fn locate_finds_the_range_that_owns_the_event() {
        let ranges = vec![
            Range {
                start: 96.0,
                end: 114.0,
            },
            Range {
                start: 196.0,
                end: 214.0,
            },
        ];

        assert_eq!(locate(&ranges, 96.0), Some(0));
        assert_eq!(locate(&ranges, 110.0), Some(0));
        assert_eq!(locate(&ranges, 114.0), Some(0));
        assert_eq!(locate(&ranges, 150.0), None);
        assert_eq!(locate(&ranges, 196.0), Some(1));
        assert_eq!(locate(&ranges, 214.0), Some(1));
        assert_eq!(locate(&ranges, 215.0), None);
        assert_eq!(locate(&ranges, f64::NAN), None);
        assert_eq!(locate(&[], 100.0), None);
    }
}
