// Text rules the chat and thread projections share: the ISO date parse, the
// absolute-path scrubber, and a folder's leaf name.

use std::sync::OnceLock;

use chrono::{Local, NaiveDate, TimeZone, Utc};
use regex::Regex;

// Strings: UTF-16 lengths, and the JavaScript whitespace set.

pub(crate) const JS_WS_CLASS: &str = r"\t\n\x0B\x0C\r \x{a0}\x{1680}\x{2000}-\x{200a}\x{2028}\x{2029}\x{202f}\x{205f}\x{3000}\x{feff}";

// ISO 8601 dates.

fn date_pattern() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"^([+-]?\d{4,6})-?(\d\d)-?(\d\d)(?:[ T](\d\d)(?::?(\d\d)(?::?(\d\d)(?:[.,](\d+))?)?)?( ?[zZ]| ?([-+])(\d\d)(?::?(\d\d))?)?)?$")
            .unwrap()
    })
}

/// A timestamp as microseconds since the epoch: an offset or
/// `Z` is UTC, none is local time.
pub fn dart_parse_micros(text: &str) -> Option<i64> {
    let c = date_pattern().captures(text)?;
    let num = |i: usize| c.get(i).map_or(Some(0), |m| m.as_str().parse::<i64>().ok());
    let year = num(1)?;
    let (month, day) = (num(2)?, num(3)?);
    let (hour, minute, second) = (num(4)?, num(5)?, num(6)?);
    let micros = match c.get(7) {
        Some(f) => {
            let digits: String = f.as_str().chars().take(6).collect();
            let scaled = format!("{digits:0<6}");
            let mut us = scaled.parse::<i64>().ok()?;
            // A seventh digit rounds into the microsecond.
            if f.as_str().len() > 6 && f.as_str().as_bytes()[6] >= b'5' {
                us += 1;
            }
            us
        }
        None => 0,
    };
    let date = NaiveDate::from_ymd_opt(i32::try_from(year).ok()?, month as u32, day as u32)?;
    let naive = date.and_hms_opt(hour as u32, minute as u32, second as u32)?;
    let base = if c.get(8).is_some() {
        let mut t = Utc.from_utc_datetime(&naive).timestamp_micros();
        if let Some(sign) = c.get(9) {
            let offset = (num(10)? * 60 + num(11)?) * 60_000_000;
            t += if sign.as_str() == "-" { offset } else { -offset };
        }
        t
    } else {
        Local.from_local_datetime(&naive).earliest()?.timestamp_micros()
    };
    Some(base + micros)
}

// Paths.

/// An absolute path in text, with JavaScript's `\s` as the separator set.
pub(crate) fn absolute_path_pattern() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        let source = r#"(?:^|[^A-Za-z0-9_])[A-Za-z]:[\\/]|\\\\[^\\\s]+\\|(?:^|[\s("'`=:,])~[\\/]|(?:^|[^A-Za-z0-9_.\-/\\])/[^/\s]+/[^\s]*"#;
        Regex::new(&source.replace(r"\s", JS_WS_CLASS)).unwrap()
    })
}

pub fn looks_like_absolute_path(value: &str) -> bool {
    absolute_path_pattern().is_match(value)
}

fn starts_path(s: &str, i: usize) -> bool {
    let mut rest = s[i..].chars();
    match rest.next() {
        Some('/' | '\\' | '~') => true,
        Some(c) if c.is_ascii_alphabetic() => rest.next() == Some(':'),
        _ => false,
    }
}

fn ends_path(c: char) -> bool {
    matches!(c, ' ' | '\t' | '\n' | '\r' | '"' | '\'' | ')' | '`' | ',' | ';')
}

/// Every absolute path in [text] as `…/<leaf>`.
pub fn scrub_absolute_paths(text: &str) -> String {
    let mut out = text.to_string();
    for _ in 0..16 {
        let Some(m) = absolute_path_pattern().find(&out) else {
            break;
        };
        let mut start = m.start();
        while start < m.end() && !starts_path(&out, start) {
            start += out[start..].chars().next().map_or(1, char::len_utf8);
        }
        let mut end = start;
        while let Some(c) = out[end..].chars().next() {
            if ends_path(c) {
                break;
            }
            end += c.len_utf8();
        }
        let raw = &out[start..end];
        let segments: Vec<&str> = raw
            .split(['\\', '/'])
            .filter(|s| !s.is_empty() && *s != "~" && !(s.len() == 2 && s.as_bytes()[0].is_ascii_alphabetic() && s.ends_with(':')))
            .collect();
        let floor = if raw.starts_with('~') { 1 } else { 3 };
        let leaf = if segments.len() < floor { "" } else { segments.last().copied().unwrap_or_default() };
        let replacement = if leaf.is_empty() { "…".to_string() } else { format!("…/{leaf}") };
        out = format!("{}{}{}", &out[..start], replacement, &out[end..]);
    }
    out
}

pub fn folder_leaf(path: &str) -> String {
    let mut s = path.replace('\\', "/");
    while s.len() > 1 && s.ends_with('/') {
        s.pop();
    }
    match s.rfind('/') {
        Some(at) => s[at + 1..].to_string(),
        None => s,
    }
}

// Files.

// The stamp.

// The report.

// The fit.

pub fn now_micros() -> i64 {
    Utc::now().timestamp_micros()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn scrubs_paths_to_their_leaf() {
        assert_eq!(scrub_absolute_paths("in /Users/k/app now"), "in …/app now");
        assert_eq!(scrub_absolute_paths("feature/link"), "feature/link");
        assert_eq!(scrub_absolute_paths("~/x"), "…/x");
        assert_eq!(scrub_absolute_paths("C:\\Users\\k\\repo"), "…/repo");
    }

    #[test]
    fn parses_dart_dates() {
        assert_eq!(dart_parse_micros("1970-01-01T00:00:01.5Z"), Some(1_500_000));
        assert_eq!(dart_parse_micros("null"), None);
    }
}
