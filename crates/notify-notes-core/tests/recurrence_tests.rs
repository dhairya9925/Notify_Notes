use chrono::{DateTime, Duration, TimeZone, Timelike, Utc};
use chrono_tz::America::New_York;
use notify_notes_core::{next_occurrence_utc, validate_rrule, RecurrenceMode};
use proptest::prelude::*;

#[test]
fn fixed_schedule_preserves_wall_clock_across_dst_spring_forward() {
    // 2026-03-07 09:00 EST (-05:00) -> 2026-03-08 09:00 EDT (-04:00)
    let anchor = New_York
        .with_ymd_and_hms(2026, 3, 7, 9, 0, 0)
        .unwrap()
        .with_timezone(&Utc);

    let next = next_occurrence_utc(
        "FREQ=DAILY;INTERVAL=1",
        "America/New_York",
        RecurrenceMode::FixedSchedule,
        anchor,
        anchor,
    )
    .unwrap()
    .unwrap();

    let next_local = next.with_timezone(&New_York);
    assert_eq!(next_local.hour(), 9);
    assert_eq!(next_local.minute(), 0);
    // Elapsed UTC hours is 23h across spring-forward, not 24h.
    assert_eq!((next - anchor).num_hours(), 23);
}

#[test]
fn fixed_schedule_preserves_wall_clock_across_dst_fall_back() {
    // 2026-10-31 09:00 EDT (-04:00) -> 2026-11-01 09:00 EST (-05:00)
    let anchor = New_York
        .with_ymd_and_hms(2026, 10, 31, 9, 0, 0)
        .unwrap()
        .with_timezone(&Utc);

    let next = next_occurrence_utc(
        "FREQ=DAILY;INTERVAL=1",
        "America/New_York",
        RecurrenceMode::FixedSchedule,
        anchor,
        anchor,
    )
    .unwrap()
    .unwrap();

    let next_local = next.with_timezone(&New_York);
    assert_eq!(next_local.hour(), 9);
    assert_eq!(next_local.minute(), 0);
    // Elapsed UTC hours is 25h across fall-back, not 24h.
    assert_eq!((next - anchor).num_hours(), 25);
}

#[test]
fn fixed_schedule_avoids_pileups_when_ignored_multiple_days() {
    let anchor = DateTime::parse_from_rfc3339("2026-06-01T09:00:00Z")
        .unwrap()
        .with_timezone(&Utc);
    let five_days_later = anchor + Duration::days(5) + Duration::minutes(10);

    let next = next_occurrence_utc(
        "FREQ=DAILY;INTERVAL=1",
        "UTC",
        RecurrenceMode::FixedSchedule,
        anchor,
        five_days_later,
    )
    .unwrap()
    .unwrap();

    assert_eq!(
        next,
        DateTime::parse_from_rfc3339("2026-06-07T09:00:00Z")
            .unwrap()
            .with_timezone(&Utc)
    );
}

#[test]
fn after_completion_schedules_relative_to_completion_time() {
    let anchor = DateTime::parse_from_rfc3339("2026-06-01T09:00:00Z")
        .unwrap()
        .with_timezone(&Utc);
    let completed = DateTime::parse_from_rfc3339("2026-06-03T14:30:00Z")
        .unwrap()
        .with_timezone(&Utc);

    let next = next_occurrence_utc(
        "FREQ=DAILY;INTERVAL=3",
        "UTC",
        RecurrenceMode::AfterCompletion,
        anchor,
        completed,
    )
    .unwrap()
    .unwrap();

    assert_eq!(
        next,
        DateTime::parse_from_rfc3339("2026-06-06T14:30:00Z")
            .unwrap()
            .with_timezone(&Utc)
    );
}

#[test]
fn rejects_invalid_timezone_and_rrule() {
    let now = Utc::now();
    assert!(validate_rrule("FREQ=DAILY", "Mars/Olympus", now).is_err());
    assert!(validate_rrule("NOT_A_RULE", "UTC", now).is_err());
}

proptest! {
    #[test]
    fn prop_next_occurrence_is_always_strictly_future_and_no_pileup(
        interval in 1u32..14,
        late_days in 0i64..60,
        late_mins in 0i64..1440,
    ) {
        let anchor = DateTime::parse_from_rfc3339("2026-01-15T09:00:00Z")
            .unwrap()
            .with_timezone(&Utc);
        let now = anchor + Duration::days(late_days) + Duration::minutes(late_mins);
        let rule = format!("FREQ=DAILY;INTERVAL={interval}");

        let next = next_occurrence_utc(
            &rule,
            "UTC",
            RecurrenceMode::FixedSchedule,
            anchor,
            now,
        )
        .unwrap()
        .unwrap();

        prop_assert!(next > anchor.max(now));
    }
}

