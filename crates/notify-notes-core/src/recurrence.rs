use std::str::FromStr;

use chrono::{DateTime, Utc};
use chrono_tz::Tz;
use rrule::RRuleSet;

use crate::error::CoreError;
use crate::models::RecurrenceMode;

/// Validates an IANA timezone identifier (e.g. `Asia/Kolkata`, `America/New_York`, `UTC`).
pub fn parse_timezone(tz_name: &str) -> Result<Tz, CoreError> {
    Tz::from_str(tz_name).map_err(|_| CoreError::InvalidTimezone(tz_name.to_string()))
}

/// Validates an iCalendar `RRULE` expression (without `RRULE:` prefix, e.g. `FREQ=DAILY;INTERVAL=1`)
/// against a sample `DTSTART` in the given timezone.
pub fn validate_rrule(rrule_expr: &str, tz_name: &str, anchor_utc: DateTime<Utc>) -> Result<(), CoreError> {
    let tz = parse_timezone(tz_name)?;
    let _ = build_rrule_set(rrule_expr, tz, anchor_utc)?;
    Ok(())
}

/// Computes the next UTC occurrence for a recurring reminder, avoiding pile-ups
/// and preserving local wall-clock time across Daylight Saving Time transitions.
///
/// - `FixedSchedule`: advances strictly from `anchor_utc` to the first occurrence strictly after `max(anchor_utc, now_utc)`.
/// - `AfterCompletion`: computes the first occurrence strictly after `now_utc` using `now_utc` as the new base `DTSTART`.
pub fn next_occurrence_utc(
    rrule_expr: &str,
    tz_name: &str,
    mode: RecurrenceMode,
    anchor_utc: DateTime<Utc>,
    now_utc: DateTime<Utc>,
) -> Result<Option<DateTime<Utc>>, CoreError> {
    let tz = parse_timezone(tz_name)?;
    let base_utc = match mode {
        RecurrenceMode::FixedSchedule => anchor_utc,
        RecurrenceMode::AfterCompletion => now_utc,
    };

    let rrule_set = build_rrule_set(rrule_expr, tz, base_utc)?;
    let search_after_utc = match mode {
        RecurrenceMode::FixedSchedule => anchor_utc.max(now_utc),
        RecurrenceMode::AfterCompletion => now_utc,
    };

    let search_after_tz = search_after_utc.with_timezone(&rrule::Tz::from(tz));
    let rrule_set = rrule_set.after(search_after_tz);
    let result = rrule_set.all(2);

    // `after()` in rrule is inclusive of `search_after_tz`, so return the first strictly future match.
    for dt in result.dates {
        let candidate = dt.with_timezone(&Utc);
        if candidate > search_after_utc {
            return Ok(Some(candidate));
        }
    }

    Ok(None)
}

fn build_rrule_set(
    rrule_expr: &str,
    tz: Tz,
    anchor_utc: DateTime<Utc>,
) -> Result<RRuleSet, CoreError> {
    let cleaned = rrule_expr.trim();
    let rule_body = cleaned.strip_prefix("RRULE:").unwrap_or(cleaned);
    if rule_body.is_empty() {
        return Err(CoreError::InvalidRrule(
            rrule_expr.to_string(),
            "empty recurrence rule".to_string(),
        ));
    }

    let local_anchor = anchor_utc.with_timezone(&tz);
    let dtstart_line = format!(
        "DTSTART;TZID={}:{}",
        tz.name(),
        local_anchor.format("%Y%m%dT%H%M%S")
    );
    let full_spec = format!("{dtstart_line}\nRRULE:{rule_body}");

    RRuleSet::from_str(&full_spec)
        .map_err(|err| CoreError::InvalidRrule(rrule_expr.to_string(), err.to_string()))
}

