// The lines of a checkout's files that hold a query, for a window's
// workspace search. The words are matched as typed, not as a pattern, and
// smart-case: any capital makes it exact.

use std::path::Path;

use serde_json::{json, Value};

/// Matches past this are left out, and the answer says so.
pub const MAX_MATCHES: usize = 400;
/// One file's share, so a generated file cannot take every row.
pub const MAX_MATCHES_PER_FILE: usize = 20;
/// A file past this is not read: it is data, not source.
pub const MAX_FILE_BYTES: u64 = 1024 * 1024;
/// A matched line is cut to this many characters around its match.
pub const MAX_LINE_CHARS: usize = 240;
/// A query shorter than this would match nearly every line.
pub const MIN_QUERY_CHARS: usize = 3;

/// Each match as `{path, line, text, start, end}`: `line` counts from one,
/// and `start` and `end` are UTF-16 offsets of the match in `text`. Second
/// is whether matches were left out.
pub fn search(dir: &str, files: &[String], query: &str) -> (Vec<Value>, bool) {
    let exact = query.chars().any(char::is_uppercase);
    let needle = if exact { query.to_string() } else { query.to_lowercase() };
    let mut matches = Vec::new();
    if needle.chars().count() < MIN_QUERY_CHARS {
        return (matches, false);
    }
    for file in files {
        let at = Path::new(dir).join(file);
        if std::fs::metadata(&at).map_or(true, |m| !m.is_file() || m.len() > MAX_FILE_BYTES) {
            continue;
        }
        let Ok(bytes) = std::fs::read(&at) else {
            continue;
        };
        // A NUL early on is a binary file.
        if bytes.iter().take(8000).any(|b| *b == 0) {
            continue;
        }
        let Ok(text) = String::from_utf8(bytes) else {
            continue;
        };
        let mut in_file = 0;
        for (index, line) in text.lines().enumerate() {
            let found = if exact { line.find(&needle) } else { find_lowercase(line, &needle) };
            let Some((start, len)) = found.map(|at| (at, matched_len(line, at, &needle, exact))) else {
                continue;
            };
            if matches.len() >= MAX_MATCHES {
                return (matches, true);
            }
            let (shown, from) = window(line, start);
            let lead = shown[..start - from].encode_utf16().count();
            let width = line[start..start + len].encode_utf16().count();
            matches.push(json!({
                "path": file,
                "line": index + 1,
                "text": shown,
                "start": lead,
                "end": lead + width,
            }));
            in_file += 1;
            if in_file >= MAX_MATCHES_PER_FILE {
                break;
            }
        }
    }
    (matches, false)
}

/// Where [needle], already lowercase, starts in [line] whatever its case.
/// Lowercasing can change a character's length, so the walk is by character.
pub fn find_lowercase(line: &str, needle: &str) -> Option<usize> {
    line.char_indices().map(|(at, _)| at).find(|at| matched_len(line, *at, needle, false) > 0)
}

/// How many bytes of [line] from [at] spell [needle]; zero when they do not.
pub fn matched_len(line: &str, at: usize, needle: &str, exact: bool) -> usize {
    if exact {
        return if line[at..].starts_with(needle) { needle.len() } else { 0 };
    }
    let mut want = needle.chars();
    let mut pending = want.next();
    let mut len = 0;
    for c in line[at..].chars() {
        if pending.is_none() {
            break;
        }
        for lower in c.to_lowercase() {
            if pending != Some(lower) {
                return 0;
            }
            pending = want.next();
        }
        len += c.len_utf8();
    }
    if pending.is_none() {
        len
    } else {
        0
    }
}

/// [line] cut to the cap around the match at [start], without its leading
/// whitespace, and the byte it now starts from.
fn window(line: &str, start: usize) -> (&str, usize) {
    let indent = line.len() - line.trim_start().len();
    let mut from = indent.min(start);
    let before = line[from..start].chars().count();
    if before > MAX_LINE_CHARS / 2 {
        let skip = before - MAX_LINE_CHARS / 2;
        from += line[from..].char_indices().nth(skip).map_or(0, |(at, _)| at);
    }
    let rest = &line[from..];
    let end = rest.char_indices().nth(MAX_LINE_CHARS).map_or(rest.len(), |(at, _)| at);
    // The match itself is never cut off.
    (&rest[..end.max(start - from)], from)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_lines_smart_case_and_skips_binaries() {
        let at = std::env::temp_dir().join(format!("cs-content-search-{}", std::process::id()));
        std::fs::create_dir_all(&at).unwrap();
        std::fs::write(at.join("a.txt"), "first\n    The Rollout bucket\nrollout again\n").unwrap();
        std::fs::write(at.join("b.bin"), b"rollout\0\x01").unwrap();
        let files = vec!["a.txt".to_string(), "b.bin".to_string(), "gone.txt".to_string()];
        let root = at.to_str().unwrap();

        let (found, more) = search(root, &files, "rollout");
        assert!(!more);
        assert_eq!(found.len(), 2);
        assert_eq!(found[0]["line"], 2);
        assert_eq!(found[0]["text"], "The Rollout bucket");
        assert_eq!((found[0]["start"].as_u64(), found[0]["end"].as_u64()), (Some(4), Some(11)));

        let (found, _) = search(root, &files, "Rollout");
        assert_eq!(found.len(), 1);
        assert!(search(root, &files, "ro").0.is_empty());
        std::fs::remove_dir_all(&at).unwrap();
    }
}
