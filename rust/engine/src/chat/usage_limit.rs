// A harness saying its account is out of usage, and when it comes back.
// Local times are the machine's own.

use std::sync::OnceLock;

use chrono::{DateTime, Duration, Local, TimeZone};
use regex::Regex;
use serde_json::Value;

use super::event::{UsageLimitInfo, UsageLimitStatus};
use super::{dart_trim, str_of};

pub fn from_claude_rate_limit_info(raw: Option<&Value>) -> Option<UsageLimitInfo> {
    let raw = raw?.as_object()?;
    let status = match str_of(raw.get("status"))? {
        "allowed" => UsageLimitStatus::Allowed,
        "allowed_warning" => UsageLimitStatus::Warning,
        "rejected" => UsageLimitStatus::Reached,
        _ => return None,
    };
    let overage = str_of(raw.get("overageStatus"));
    Some(UsageLimitInfo {
        status,
        resets_at: raw.get("resetsAt").and_then(Value::as_f64).map(|s| dart_round(s * 1000.0)),
        window: str_of(raw.get("rateLimitType")).map(str::to_string),
        utilization: raw.get("utilization").and_then(Value::as_f64),
        message: None,
        grace_active: raw.get("rateLimitGraceActive") == Some(&Value::Bool(true))
            && overage != Some("allowed")
            && overage != Some("allowed_warning")
            && raw.get("overageInUse") != Some(&Value::Bool(true))
            && raw.get("isUsingOverage") != Some(&Value::Bool(true)),
    })
}

/// `UsageLimitInfo.resetLabel`: "resets 4:12 PM" in local time, or None.
pub fn reset_label(info: &UsageLimitInfo) -> Option<String> {
    let at = Local.timestamp_millis_opt(info.resets_at?).single()?;
    Some(format!("resets {}", format_limit_reset(at, Local::now())))
}

/// The time alone today, with its weekday otherwise.
pub fn format_limit_reset(at: DateTime<Local>, now: DateTime<Local>) -> String {
    use chrono::Timelike;
    let h12 = match at.hour() % 12 {
        0 => 12,
        h => h,
    };
    let time = format!("{h12}:{:02} {}", at.minute(), if at.hour() < 12 { "AM" } else { "PM" });
    if at.date_naive() == now.date_naive() {
        return time;
    }
    format!("{} {time}", at.format("%a"))
}

/// `double.round()`: half away from zero.
fn dart_round(f: f64) -> i64 {
    f.round() as i64
}

/// A reached limit read from a harness's words.
pub fn from_text(text: &str) -> Option<UsageLimitInfo> {
    if !looks_like_usage_limit(text) {
        return None;
    }
    Some(UsageLimitInfo {
        status: UsageLimitStatus::Reached,
        resets_at: parse_limit_reset(text, Local::now()).map(|t| t.timestamp_millis()),
        window: None,
        utilization: None,
        message: Some(dart_trim(text).to_string()),
        grace_active: false,
    })
}

pub fn looks_like_usage_limit(text: &str) -> bool {
    static LIMIT: OnceLock<Vec<Regex>> = OnceLock::new();
    static NOT: OnceLock<Vec<Regex>> = OnceLock::new();
    if dart_trim(text).is_empty() {
        return false;
    }
    let compile = |ps: &[&str]| -> Vec<Regex> { ps.iter().map(|p| Regex::new(&format!("(?i){p}")).unwrap()).collect() };
    let not = NOT.get_or_init(|| compile(&[r"context limit", r"retrying", r"provider rate limit", r"recursion limit|size limit|match limit"]));
    if not.iter().any(|r| r.is_match(text)) {
        return false;
    }
    LIMIT
        .get_or_init(|| {
            compile(&[
                r"usage limit",
                r"hit your (usage )?limit",
                r"\blimit reached\b",
                r"reached (your|the) (usage |plan |weekly |daily )?limit",
                r"limit will reset",
                r"out of (extra )?usage",
                r"quota (exceeded|exhausted)",
            ])
        })
        .iter()
        .any(|r| r.is_match(text))
}

/// An epoch after a bar, a clock time, or a span from now.
pub fn parse_limit_reset(text: &str, now: DateTime<Local>) -> Option<DateTime<Local>> {
    static EPOCH: OnceLock<Regex> = OnceLock::new();
    static AT: OnceLock<Regex> = OnceLock::new();
    static IN: OnceLock<Regex> = OnceLock::new();
    static PART: OnceLock<Regex> = OnceLock::new();
    let epoch = EPOCH.get_or_init(|| Regex::new(r"\|(\d{10})\b").unwrap());
    if let Some(m) = epoch.captures(text) {
        let secs: i64 = m[1].parse().ok()?;
        return Local.timestamp_opt(secs, 0).single();
    }
    let at = AT.get_or_init(|| Regex::new(r"(?i)(?:resets?|try again)\s+(?:at\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)?").unwrap());
    if let Some(m) = at.captures(text) {
        let mut hour: u32 = m[1].parse().ok()?;
        let minute: u32 = m.get(2).and_then(|g| g.as_str().parse().ok()).unwrap_or(0);
        let meridiem = m.get(3).map(|g| g.as_str().to_lowercase());
        if !(meridiem.is_none() && m.get(2).is_none()) && hour <= 24 && minute < 60 {
            if meridiem.as_deref() == Some("pm") && hour < 12 {
                hour += 12;
            }
            if meridiem.as_deref() == Some("am") && hour == 12 {
                hour = 0;
            }
            let day = now.date_naive();
            let naive = day.and_hms_opt(0, 0, 0)? + Duration::hours(hour as i64) + Duration::minutes(minute as i64);
            let mut when = Local.from_local_datetime(&naive).earliest()?;
            if when <= now {
                when += Duration::days(1);
            }
            return Some(when);
        }
    }
    let span = IN.get_or_init(|| Regex::new(r"(?i)in\s+((?:\d+\s*(?:days?|d|hours?|hrs?|h|minutes?|mins?|m)\b[\s,and]*)+)").unwrap());
    if let Some(m) = span.captures(text) {
        let part = PART.get_or_init(|| Regex::new(r"(?i)(\d+)\s*(days?|d|hours?|hrs?|h|minutes?|mins?|m)\b").unwrap());
        let mut total = Duration::zero();
        for p in part.captures_iter(&m[1]) {
            let n: i64 = p[1].parse().ok()?;
            let unit = p[2].to_lowercase();
            total += if unit.starts_with('d') {
                Duration::days(n)
            } else if unit.starts_with('h') {
                Duration::hours(n)
            } else {
                Duration::minutes(n)
            };
        }
        if total > Duration::zero() {
            return Some(now + total);
        }
    }
    None
}
