use chrono::{DateTime, Datelike, Duration, LocalResult, NaiveDate, NaiveTime, TimeZone, Utc, Weekday};
use chrono_tz::Tz;
use serde::{Deserialize, Serialize};

use crate::models::RecurrenceMode;

/// Structured result of parsing a single-line quick-capture input.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct QuickCaptureResult {
    pub raw_input: String,
    pub title: String,
    pub tags: Vec<String>,
    pub due_at_utc: Option<DateTime<Utc>>,
    pub remind_at_utc: Option<DateTime<Utc>>,
    pub rrule: Option<String>,
    pub recurrence_mode: RecurrenceMode,
    pub preview_summary: String,
    pub is_ambiguous: bool,
}

/// Parses plain-English quick-capture lines such as:
/// - `"Pay rent tomorrow 6pm"`
/// - `"Call dentist in 2 hours #personal"`
/// - `"Weekly review every Sunday 5pm"`
/// - `"Take medicine every day 9am"`
/// - `"Water plants every 3 days after completion"`
pub fn parse_quick_capture(
    input: &str,
    now_utc: DateTime<Utc>,
    tz: Tz,
) -> QuickCaptureResult {
    let raw = input.trim().to_string();
    let now_local = now_utc.with_timezone(&tz);

    // 1. Extract #tags while preserving remaining words in order.
    let mut tags = Vec::new();
    let mut words: Vec<String> = Vec::new();
    for token in raw.split_whitespace() {
        if let Some(tag) = token.strip_prefix('#') {
            let clean_tag = tag
                .trim_matches(|c: char| !c.is_alphanumeric() && c != '-' && c != '_')
                .to_lowercase();
            if !clean_tag.is_empty() {
                if !tags.contains(&clean_tag) {
                    tags.push(clean_tag);
                }
                continue;
            }
        }
        words.push(token.to_string());
    }

    let text_no_tags = words.join(" ");
    let lower = text_no_tags.to_lowercase();

    let mut rrule: Option<String> = None;
    let mut recurrence_mode = RecurrenceMode::FixedSchedule;
    let mut target_date: Option<NaiveDate> = None;
    let mut target_time: Option<NaiveTime> = None;
    let mut relative_delta: Option<Duration> = None;
    let mut is_ambiguous = false;
    let mut consumed_spans: Vec<(usize, usize)> = Vec::new();

    // Helper to record matched token indices on whitespace-split words.
    let lower_words: Vec<String> = words.iter().map(|w| w.to_lowercase()).collect();

    // 2. Check relative duration: "in N minute(s)/min/m | hour(s)/hr/h | day(s)/d"
    for i in 0..lower_words.len() {
        if lower_words[i] == "in" && i + 1 < lower_words.len() {
            if let Some((dur, used)) = parse_relative_duration(&lower_words[i + 1..]) {
                relative_delta = Some(dur);
                consumed_spans.push((i, i + 1 + used));
                break;
            }
        }
    }

    // 3. Check recurrence phrases ("every day", "every N days", "every Sunday", "on the 1st", "after completion").
    if let Some((idx, end_idx, mode)) = find_after_completion(&lower_words) {
        recurrence_mode = mode;
        consumed_spans.push((idx, end_idx));
    }

    if let Some((idx, end_idx, rule, opt_date)) = find_recurrence(&lower_words, now_local.date_naive()) {
        rrule = Some(rule);
        if let Some(d) = opt_date {
            target_date = Some(d);
        }
        consumed_spans.push((idx, end_idx));
    }

    // 4. Check explicit day keywords ("today", "tonight", "tomorrow", "next <weekday>", "<weekday>", "YYYY-MM-DD", "MM/DD")
    if relative_delta.is_none() && target_date.is_none() {
        if let Some((idx, end_idx, d, ambig, opt_t)) =
            find_date_phrase(&lower_words, now_local.date_naive())
        {
            target_date = Some(d);
            is_ambiguous |= ambig;
            if let Some(t) = opt_t {
                target_time = Some(t);
            }
            consumed_spans.push((idx, end_idx));
        }
    }

    // 5. Check explicit time ("6pm", "6:30 pm", "18:00", "at 9am", "noon", "morning", "evening")
    if relative_delta.is_none() {
        if let Some((idx, end_idx, t)) = find_time_phrase(&lower_words) {
            target_time = Some(t);
            consumed_spans.push((idx, end_idx));
        }
    }

    // Compute final UTC timestamps.
    let computed_utc = if let Some(delta) = relative_delta {
        Some(now_utc + delta)
    } else if target_date.is_some() || target_time.is_some() || rrule.is_some() {
        let mut date = target_date.unwrap_or_else(|| now_local.date_naive());
        let time = target_time.unwrap_or_else(|| NaiveTime::from_hms_opt(9, 0, 0).unwrap());

        // If only a time or daily recurrence was specified and today's time already passed, advance to tomorrow.
        if target_date.is_none() {
            if let Some(candidate) = resolve_local_datetime(tz, date, time) {
                if candidate <= now_utc {
                    date += Duration::days(1);
                }
            }
        }
        resolve_local_datetime(tz, date, time)
    } else {
        None
    };

    // Reconstruct clean title excluding consumed date/time/recurrence tokens.
    let mut title_words = Vec::new();
    for (idx, word) in words.iter().enumerate() {
        let is_consumed = consumed_spans
            .iter()
            .any(|&(start, end)| idx >= start && idx < end);
        if !is_consumed {
            title_words.push(word.as_str());
        }
    }
    let clean_title = {
        let joined = title_words.join(" ").trim().to_string();
        if joined.is_empty() {
            text_no_tags.clone()
        } else {
            joined
        }
    };

    let preview_summary = build_preview_summary(computed_utc, rrule.as_deref(), recurrence_mode, tz, is_ambiguous, &lower);

    QuickCaptureResult {
        raw_input: raw,
        title: clean_title,
        tags,
        due_at_utc: computed_utc,
        remind_at_utc: computed_utc,
        rrule,
        recurrence_mode,
        preview_summary,
        is_ambiguous,
    }
}

fn parse_relative_duration(tail: &[String]) -> Option<(Duration, usize)> {
    let first = tail.first()?;
    // Compact form e.g. "30m", "2h", "3d"
    if let Some(num_str) = first.strip_suffix('m') {
        if let Ok(mins) = num_str.parse::<i64>() {
            if mins > 0 {
                return Some((Duration::minutes(mins), 1));
            }
        }
    }
    if let Some(num_str) = first.strip_suffix('h') {
        if let Ok(hrs) = num_str.parse::<i64>() {
            if hrs > 0 {
                return Some((Duration::hours(hrs), 1));
            }
        }
    }
    if let Some(num_str) = first.strip_suffix('d') {
        if let Ok(days) = num_str.parse::<i64>() {
            if days > 0 {
                return Some((Duration::days(days), 1));
            }
        }
    }

    let n = first.parse::<i64>().ok()?;
    if n <= 0 {
        return None;
    }
    let unit = tail.get(1)?.trim_end_matches('s');
    let dur = match unit {
        "minute" | "min" | "mins" => Duration::minutes(n),
        "hour" | "hr" | "hrs" => Duration::hours(n),
        "day" => Duration::days(n),
        "week" | "wk" => Duration::weeks(n),
        _ => return None,
    };
    Some((dur, 2))
}

fn find_after_completion(words: &[String]) -> Option<(usize, usize, RecurrenceMode)> {
    for i in 0..words.len() {
        if words[i] == "after" && i + 1 < words.len() {
            let next = words[i + 1].trim_matches(|c: char| !c.is_alphanumeric());
            if matches!(next, "completion" | "finishing" | "done" | "last") {
                return Some((i, i + 2, RecurrenceMode::AfterCompletion));
            }
        }
    }
    None
}

fn find_recurrence(
    words: &[String],
    today: NaiveDate,
) -> Option<(usize, usize, String, Option<NaiveDate>)> {
    // Pass 1: explicit "every ..." and "on the ..." phrases take precedence over standalone adjectives
    // so titles like "Weekly review every Sunday 5pm" preserve "Weekly" in the title.
    for i in 0..words.len() {
        if words[i] == "every" && i + 1 < words.len() {
            let next = words[i + 1].as_str();
            if next == "day" {
                return Some((i, i + 2, "FREQ=DAILY;INTERVAL=1".to_string(), None));
            }
            if next == "week" {
                return Some((i, i + 2, "FREQ=WEEKLY;INTERVAL=1".to_string(), None));
            }
            if next == "month" {
                return Some((i, i + 2, "FREQ=MONTHLY;INTERVAL=1".to_string(), None));
            }
            if let Some((wd, ical_day)) = parse_weekday(next) {
                let d = next_weekday_on_or_after(today, wd, false);
                return Some((
                    i,
                    i + 2,
                    format!("FREQ=WEEKLY;INTERVAL=1;BYDAY={ical_day}"),
                    Some(d),
                ));
            }
            if let Ok(interval) = next.parse::<u32>() {
                if interval > 0 && i + 2 < words.len() {
                    let unit = words[i + 2].trim_end_matches('s');
                    let freq = match unit {
                        "day" => Some("DAILY"),
                        "week" => Some("WEEKLY"),
                        "month" => Some("MONTHLY"),
                        _ => None,
                    };
                    if let Some(f) = freq {
                        return Some((
                            i,
                            i + 3,
                            format!("FREQ={f};INTERVAL={interval}"),
                            None,
                        ));
                    }
                }
            }
        }
        // "on the 1st", "on the 15th"
        if words[i] == "on"
            && words.get(i + 1).map(|s| s.as_str()) == Some("the")
            && i + 2 < words.len()
        {
            if let Some(day) = parse_ordinal_day(&words[i + 2]) {
                let next_d = next_month_day(today, day);
                return Some((
                    i,
                    i + 3,
                    format!("FREQ=MONTHLY;INTERVAL=1;BYMONTHDAY={day}"),
                    Some(next_d),
                ));
            }
        }
    }

    // Pass 2: standalone trailing "daily" / "weekly" / "monthly" keywords (only after word 0).
    for i in 1..words.len() {
        if words[i] == "daily" {
            return Some((i, i + 1, "FREQ=DAILY;INTERVAL=1".to_string(), None));
        }
        if words[i] == "weekly" {
            return Some((i, i + 1, "FREQ=WEEKLY;INTERVAL=1".to_string(), None));
        }
        if words[i] == "monthly" {
            return Some((i, i + 1, "FREQ=MONTHLY;INTERVAL=1".to_string(), None));
        }
    }
    None
}

fn find_date_phrase(
    words: &[String],
    today: NaiveDate,
) -> Option<(usize, usize, NaiveDate, bool, Option<NaiveTime>)> {
    for i in 0..words.len() {
        let w = words[i].as_str();
        match w {
            "today" => return Some((i, i + 1, today, false, None)),
            "tonight" => {
                return Some((
                    i,
                    i + 1,
                    today,
                    false,
                    NaiveTime::from_hms_opt(20, 0, 0),
                ))
            }
            "tomorrow" | "tmr" | "tmrw" => {
                return Some((i, i + 1, today + Duration::days(1), false, None))
            }
            "next" if i + 1 < words.len() => {
                if let Some((wd, _)) = parse_weekday(&words[i + 1]) {
                    let d = next_weekday_on_or_after(today + Duration::days(1), wd, true);
                    return Some((i, i + 2, d, true, None));
                }
            }
            _ => {
                if let Some((wd, _)) = parse_weekday(w) {
                    let d = next_weekday_on_or_after(today, wd, false);
                    return Some((i, i + 1, d, false, None));
                }
                if let Ok(iso) = NaiveDate::parse_from_str(w, "%Y-%m-%d") {
                    return Some((i, i + 1, iso, false, None));
                }
                if let Some((m, d)) = parse_slash_date(w) {
                    if let Some(candidate) = NaiveDate::from_ymd_opt(today.year(), m, d) {
                        let resolved = if candidate < today {
                            NaiveDate::from_ymd_opt(today.year() + 1, m, d).unwrap_or(candidate)
                        } else {
                            candidate
                        };
                        return Some((i, i + 1, resolved, true, None));
                    }
                }
            }
        }
    }
    None
}

fn find_time_phrase(words: &[String]) -> Option<(usize, usize, NaiveTime)> {
    for i in 0..words.len() {
        let w = words[i].as_str();
        if w == "at" && i + 1 < words.len() {
            if let Some((t, used)) = parse_time_tokens(&words[i + 1..]) {
                return Some((i, i + 1 + used, t));
            }
        }
        if let Some((t, used)) = parse_time_tokens(&words[i..]) {
            return Some((i, i + used, t));
        }
    }
    None
}

fn parse_time_tokens(slice: &[String]) -> Option<(NaiveTime, usize)> {
    let first = slice.first()?.as_str();
    match first {
        "noon" => return Some((NaiveTime::from_hms_opt(12, 0, 0)?, 1)),
        "midnight" => return Some((NaiveTime::from_hms_opt(0, 0, 0)?, 1)),
        "morning" => return Some((NaiveTime::from_hms_opt(9, 0, 0)?, 1)),
        "afternoon" => return Some((NaiveTime::from_hms_opt(14, 0, 0)?, 1)),
        "evening" => return Some((NaiveTime::from_hms_opt(18, 0, 0)?, 1)),
        _ => {}
    }

    // "6pm", "6:30pm"
    if let Some(t) = parse_ampm_single(first) {
        return Some((t, 1));
    }

    // "6 pm", "6:30 pm"
    if let Some(second) = slice.get(1) {
        let s2 = second.to_lowercase();
        if s2 == "am" || s2 == "pm" {
            if let Some(t) = parse_ampm_single(&format!("{first}{s2}")) {
                return Some((t, 2));
            }
        }
    }

    // 24h "18:00"
    if first.contains(':') {
        if let Ok(t) = NaiveTime::parse_from_str(first, "%H:%M") {
            return Some((t, 1));
        }
    }

    None
}

fn parse_ampm_single(token: &str) -> Option<NaiveTime> {
    let lower = token.to_lowercase();
    let (num_part, is_pm) = if let Some(s) = lower.strip_suffix("pm") {
        (s, true)
    } else if let Some(s) = lower.strip_suffix("am") {
        (s, false)
    } else {
        return None;
    };

    let (hour_raw, min_raw) = if let Some((h, m)) = num_part.split_once(':') {
        (h.parse::<u32>().ok()?, m.parse::<u32>().ok()?)
    } else {
        (num_part.parse::<u32>().ok()?, 0)
    };

    if hour_raw == 0 || hour_raw > 12 || min_raw >= 60 {
        return None;
    }

    let hour24 = match (hour_raw, is_pm) {
        (12, false) => 0,
        (12, true) => 12,
        (h, false) => h,
        (h, true) => h + 12,
    };

    NaiveTime::from_hms_opt(hour24, min_raw, 0)
}

fn parse_weekday(token: &str) -> Option<(Weekday, &'static str)> {
    match token.trim_end_matches('s') {
        "mon" | "monday" => Some((Weekday::Mon, "MO")),
        "tue" | "tues" | "tuesday" => Some((Weekday::Tue, "TU")),
        "wed" | "wednesday" => Some((Weekday::Wed, "WE")),
        "thu" | "thur" | "thurs" | "thursday" => Some((Weekday::Thu, "TH")),
        "fri" | "friday" => Some((Weekday::Fri, "FR")),
        "sat" | "saturday" => Some((Weekday::Sat, "SA")),
        "sun" | "sunday" => Some((Weekday::Sun, "SU")),
        _ => None,
    }
}

fn next_weekday_on_or_after(from: NaiveDate, target: Weekday, force_next_week: bool) -> NaiveDate {
    let from_num = from.weekday().num_days_from_monday() as i64;
    let target_num = target.num_days_from_monday() as i64;
    let mut delta = (target_num - from_num).rem_euclid(7);
    if force_next_week && delta == 0 {
        delta = 7;
    }
    from + Duration::days(delta)
}

fn parse_ordinal_day(token: &str) -> Option<u32> {
    let digits: String = token.chars().take_while(|c| c.is_ascii_digit()).collect();
    let day = digits.parse::<u32>().ok()?;
    if (1..=31).contains(&day) {
        Some(day)
    } else {
        None
    }
}

fn next_month_day(from: NaiveDate, day: u32) -> NaiveDate {
    if from.day() <= day {
        if let Some(d) = NaiveDate::from_ymd_opt(from.year(), from.month(), day) {
            return d;
        }
    }
    let (y, m) = if from.month() == 12 {
        (from.year() + 1, 1)
    } else {
        (from.year(), from.month() + 1)
    };
    NaiveDate::from_ymd_opt(y, m, day.min(28)).unwrap_or(from)
}

fn parse_slash_date(token: &str) -> Option<(u32, u32)> {
    let (a, b) = token.split_once('/')?;
    let m = a.parse::<u32>().ok()?;
    let d = b.parse::<u32>().ok()?;
    if (1..=12).contains(&m) && (1..=31).contains(&d) {
        Some((m, d))
    } else {
        None
    }
}

fn resolve_local_datetime(tz: Tz, date: NaiveDate, time: NaiveTime) -> Option<DateTime<Utc>> {
    let naive = date.and_time(time);
    match tz.from_local_datetime(&naive) {
        LocalResult::Single(dt) => Some(dt.with_timezone(&Utc)),
        LocalResult::Ambiguous(first, _) => Some(first.with_timezone(&Utc)),
        LocalResult::None => {
            // Spring-forward gap: advance 1 hour so the reminder still resolves cleanly.
            let shifted = naive + Duration::hours(1);
            tz.from_local_datetime(&shifted)
                .earliest()
                .map(|dt| dt.with_timezone(&Utc))
        }
    }
}

fn build_preview_summary(
    computed_utc: Option<DateTime<Utc>>,
    rrule: Option<&str>,
    mode: RecurrenceMode,
    tz: Tz,
    is_ambiguous: bool,
    _lower: &str,
) -> String {
    let mut parts = Vec::new();
    if let Some(dt_utc) = computed_utc {
        let local = dt_utc.with_timezone(&tz);
        parts.push(format!("Due: {}", local.format("%a %d %b %Y, %I:%M %p")));
    } else {
        parts.push("Note (no due time)".to_string());
    }

    if let Some(rule) = rrule {
        let mode_label = match mode {
            RecurrenceMode::FixedSchedule => "fixed",
            RecurrenceMode::AfterCompletion => "after completion",
        };
        parts.push(format!("Repeats ({rule}, {mode_label})"));
    }

    if is_ambiguous {
        parts.push("Check date interpretation".to_string());
    }

    parts.join(" · ")
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono_tz::Asia::Kolkata;

    fn now_kolkata() -> DateTime<Utc> {
        Kolkata
            .with_ymd_and_hms(2026, 12, 17, 10, 0, 0)
            .unwrap()
            .with_timezone(&Utc)
    }

    #[test]
    fn parses_tomorrow_6pm_with_tags() {
        let res = parse_quick_capture("Pay rent tomorrow 6pm #finance", now_kolkata(), Kolkata);
        assert_eq!(res.title, "Pay rent");
        assert_eq!(res.tags, vec!["finance"]);
        let local = res.due_at_utc.unwrap().with_timezone(&Kolkata);
        assert_eq!(local.format("%Y-%m-%d %H:%M").to_string(), "2026-12-18 18:00");
        assert!(res.rrule.is_none());
    }

    #[test]
    fn parses_relative_hours() {
        let base = now_kolkata();
        let res = parse_quick_capture("Call dentist in 2 hours", base, Kolkata);
        assert_eq!(res.title, "Call dentist");
        assert_eq!(res.remind_at_utc, Some(base + Duration::hours(2)));
    }

    #[test]
    fn parses_weekly_recurrence() {
        let res = parse_quick_capture("Weekly review every Sunday 5pm", now_kolkata(), Kolkata);
        assert_eq!(res.title, "Weekly review");
        assert_eq!(res.rrule.as_deref(), Some("FREQ=WEEKLY;INTERVAL=1;BYDAY=SU"));
        let local = res.due_at_utc.unwrap().with_timezone(&Kolkata);
        assert_eq!(local.weekday(), Weekday::Sun);
        assert_eq!(local.format("%H:%M").to_string(), "17:00");
    }

    #[test]
    fn parses_after_completion_recurrence() {
        let res = parse_quick_capture(
            "Water plants every 3 days after completion",
            now_kolkata(),
            Kolkata,
        );
        assert_eq!(res.title, "Water plants");
        assert_eq!(res.rrule.as_deref(), Some("FREQ=DAILY;INTERVAL=3"));
        assert_eq!(res.recurrence_mode, RecurrenceMode::AfterCompletion);
    }
}
