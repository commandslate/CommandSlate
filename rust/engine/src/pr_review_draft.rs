//! The operator's review of one PR/MR, not sent yet (prr1): line comments, a
//! summary, replies, and on GitLab the files ticked as viewed. Kept in the
//! workspace's `pr-reviews/`, one file a request, written whole before a
//! change is answered, so it survives a restart. A comment leaves it only when
//! the operator removes it or the host has it: one whose lines a push took
//! away stays, marked as no longer fitting.

use std::path::{Path, PathBuf};

use serde_json::{json, Map, Value};

use crate::sync::Locked;
use crate::thread_checkpoints::{lane, write_atomically};

/// A line of a diff: `+`, `-` or a space, its number in each version (for an
/// added or removed line, where the other version stands) and the hunk it is in.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Line {
    pub kind: char,
    pub old: i64,
    pub new: i64,
    pub hunk: usize,
    pub text: String,
}

fn hunk_start(line: &str) -> Option<(i64, i64)> {
    let mut parts = line.strip_prefix("@@ ")?.split(' ');
    let number = |part: Option<&str>, mark: char| part?.strip_prefix(mark)?.split(',').next()?.parse::<i64>().ok();
    Some((number(parts.next(), '-')?, number(parts.next(), '+')?))
}

/// The lines of [patch], from its first hunk on.
pub fn lines_of(patch: &str) -> Vec<Line> {
    let mut out = Vec::new();
    let (mut old, mut new, mut hunk) = (0, 0, 0);
    for raw in patch.strip_suffix('\n').unwrap_or(patch).split('\n') {
        if let Some((o, n)) = hunk_start(raw) {
            (old, new, hunk) = (o, n, hunk + 1);
            continue;
        }
        // `\ No newline at end of file` is about the line before it.
        if hunk == 0 || raw.starts_with('\\') {
            continue;
        }
        let kind = raw.chars().next().filter(|c| matches!(c, '+' | '-')).unwrap_or(' ');
        out.push(Line { kind, old, new, hunk, text: raw.get(1..).unwrap_or_default().to_string() });
        old += i64::from(kind != '+');
        new += i64::from(kind != '-');
    }
    out
}

/// One file's lines, by the names it goes by.
pub struct Changed<'a> {
    pub path: &'a str,
    pub old_path: Option<&'a str>,
    pub patch: Option<&'a str>,
}

/// An end of a comment's run as GitLab names it: the line in each version.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct End {
    pub old: i64,
    pub new: i64,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Comment {
    pub id: String,
    pub path: String,
    /// The name a renamed file had.
    pub old_path: Option<String>,
    /// On removed lines, numbered in the old version; else in the new one.
    pub old_side: bool,
    pub start: i64,
    pub line: i64,
    pub code: Vec<String>,
    pub body: String,
    pub fits: bool,
    /// The commit [fits] was worked out at; empty before it was.
    pub head: String,
    pub from: End,
    pub to: End,
    /// Whether the last line is one both versions have, which GitLab names by both numbers.
    pub unchanged: bool,
    /// The same of the first.
    pub starts_unchanged: bool,
}

/// Fewer characters than this (a lone brace) say too little to find moved lines by.
const TELLING: usize = 4;

impl Comment {
    /// Places it on [files] as they are at [head]: where it was, else where
    /// its lines went when they are found once and only once.
    pub fn place(&mut self, files: &[Changed], head: &str) {
        self.head = head.to_string();
        self.fits = false;
        let file = files.iter().find(|f| f.path == self.path).or_else(|| files.iter().find(|f| f.old_path == Some(&self.path)));
        let Some(file) = file else { return };
        let side: Vec<Line> =
            lines_of(file.patch.unwrap_or_default()).into_iter().filter(|l| if self.old_side { l.kind == '-' } else { l.kind != '-' }).collect();
        let number = |l: &Line| if self.old_side { l.old } else { l.new };
        let size = self.code.len();
        if size == 0 || side.len() < size {
            return;
        }
        // Consecutive lines of one hunk that read as the comment's do.
        let runs: Vec<&[Line]> = side
            .windows(size)
            .filter(|w| w[0].hunk == w[size - 1].hunk && number(&w[size - 1]) - number(&w[0]) == size as i64 - 1)
            .filter(|w| w.iter().zip(&self.code).all(|(l, code)| l.text == *code))
            .collect();
        let telling = self.code.iter().flat_map(|c| c.chars()).filter(|c| !c.is_whitespace()).count() >= TELLING;
        let run = match (runs.iter().find(|r| number(&r[0]) == self.start), runs.as_slice()) {
            (Some(same), _) => *same,
            (None, [only]) if telling => *only,
            _ => return,
        };
        let (first, last) = (&run[0], &run[size - 1]);
        let (start, line) = (number(first), number(last));
        self.from = End { old: first.old, new: first.new };
        self.to = End { old: last.old, new: last.new };
        (self.starts_unchanged, self.unchanged) = (first.kind == ' ', last.kind == ' ');
        (self.start, self.line, self.fits) = (start, line, true);
        (self.path, self.old_path) = (file.path.to_string(), file.old_path.map(String::from));
    }

    /// A comment as a client sends it, or why it is none.
    pub fn from_wire(v: &Value) -> Result<Comment, String> {
        let text = |key: &str| v.get(key).and_then(Value::as_str).unwrap_or_default().to_string();
        let number = |key: &str| v.get(key).and_then(Value::as_i64).unwrap_or(0);
        let code = v.get("code").and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_str).map(String::from).collect::<Vec<_>>();
        let c = Comment {
            id: text("id"),
            path: text("path"),
            old_side: v.get("side").and_then(Value::as_str) == Some("old"),
            start: number("startLine"),
            line: number("line"),
            code,
            body: text("body"),
            ..Comment::default()
        };
        if c.id.is_empty() || c.path.is_empty() || c.body.trim().is_empty() || c.start < 1 || c.line - c.start + 1 != c.code.len() as i64 {
            return Err("A comment needs a file, its lines and some words.".into());
        }
        Ok(c)
    }

    pub fn to_wire(&self) -> Value {
        json!({
            "id": self.id, "path": self.path, "side": if self.old_side { "old" } else { "new" },
            "startLine": self.start, "line": self.line, "code": self.code, "body": self.body,
            // Not placed yet says nothing against it.
            "fits": self.fits || self.head.is_empty(),
        })
    }

    fn to_kept(&self) -> Value {
        let mut out = self.to_wire();
        out["fits"] = json!(self.fits);
        out["head"] = json!(self.head);
        out["oldPath"] = json!(self.old_path);
        out["from"] = json!([self.from.old, self.from.new]);
        out["to"] = json!([self.to.old, self.to.new]);
        out["unchanged"] = json!([self.starts_unchanged, self.unchanged]);
        out
    }

    fn from_kept(v: &Value) -> Result<Comment, String> {
        let end = |key: &str| {
            let at = |i: usize| v.get(key).and_then(|e| e.get(i)).and_then(Value::as_i64).unwrap_or(0);
            End { old: at(0), new: at(1) }
        };
        let unchanged = |i: usize| v.get("unchanged").and_then(|e| e.get(i)) == Some(&json!(true));
        Ok(Comment {
            fits: v.get("fits") == Some(&json!(true)),
            head: v.get("head").and_then(Value::as_str).unwrap_or_default().to_string(),
            old_path: v.get("oldPath").and_then(Value::as_str).map(String::from),
            from: end("from"),
            to: end("to"),
            starts_unchanged: unchanged(0),
            unchanged: unchanged(1),
            ..Comment::from_wire(v)?
        })
    }
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Draft {
    pub rev: i64,
    pub comments: Vec<Comment>,
    pub summary: String,
    /// Review thread id to the reply being written.
    pub replies: Map<String, Value>,
    /// Path to the sign of what was ticked, where the host keeps no tick of its own.
    pub viewed: Map<String, Value>,
    /// What a submit wrote down before it asked the host, until the host's answer is known.
    pub sending: Option<Value>,
}

impl Draft {
    pub fn to_wire(&self) -> Value {
        json!({
            "rev": self.rev,
            "comments": self.comments.iter().map(Comment::to_wire).collect::<Vec<_>>(),
            "summary": self.summary,
            "replies": self.replies.iter().map(|(d, b)| json!({"discussion": d, "body": b})).collect::<Vec<_>>(),
            "sending": self.sending.is_some(),
        })
    }

    fn to_kept(&self) -> Value {
        json!({
            "v": 1, "rev": self.rev, "comments": self.comments.iter().map(Comment::to_kept).collect::<Vec<_>>(),
            "summary": self.summary, "replies": self.replies, "viewed": self.viewed, "sending": self.sending,
        })
    }

    fn from_kept(v: &Value) -> Result<Draft, String> {
        let map = |key: &str| v.get(key).and_then(Value::as_object).cloned().unwrap_or_default();
        Ok(Draft {
            rev: v.get("rev").and_then(Value::as_i64).ok_or("no rev")?,
            comments: v.get("comments").and_then(Value::as_array).ok_or("no comments")?.iter().map(Comment::from_kept).collect::<Result<_, _>>()?,
            summary: v.get("summary").and_then(Value::as_str).ok_or("no summary")?.to_string(),
            replies: map("replies"),
            viewed: map("viewed"),
            sending: v.get("sending").filter(|s| s.is_object()).cloned(),
        })
    }
}

/// Where the draft for request [number] of the repo at [origin] is kept. The
/// repo's address names it, so a thread's worktree and the project share one.
pub fn file_of(workspace: &Path, repo: &str, origin: &str, number: i64) -> PathBuf {
    let address = origin.trim().trim_end_matches('/').trim_end_matches(".git").to_lowercase();
    let address = address.rsplit("://").next().unwrap_or_default();
    let address = address.rsplit('@').next().unwrap_or_default().replace(':', "/");
    let repo: String = repo.chars().map(|c| if c.is_ascii_alphanumeric() || c == '-' { c } else { '_' }).take(40).collect();
    workspace.join("pr-reviews").join(format!("{repo}-{number}-{}.json", &crate::environments::sha256_hex(address.as_bytes())[..12]))
}

fn read(file: &Path) -> Result<Draft, String> {
    let text = match std::fs::read_to_string(file) {
        Ok(text) => text,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Draft::default()),
        Err(e) => return Err(format!("Your draft could not be read ({e}): {}", file.display())),
    };
    // Never taken for an empty one: the next change would write over it.
    serde_json::from_str::<Value>(&text)
        .map_err(|e| e.to_string())
        .and_then(|v| Draft::from_kept(&v))
        .map_err(|e| format!("Your draft could not be read ({e}): {}", file.display()))
}

fn lane_of(file: &Path) -> std::sync::Arc<std::sync::Mutex<()>> {
    lane(&file.to_string_lossy())
}

pub fn load(file: &Path) -> Result<Draft, String> {
    let lane = lane_of(file);
    let _held = lane.locked();
    read(file)
}

/// [change] made to the draft and on disk before this answers. One that
/// changes nothing writes nothing and keeps the rev.
pub fn change(file: &Path, change: impl FnOnce(&mut Draft)) -> Result<Draft, String> {
    let lane = lane_of(file);
    let _held = lane.locked();
    let was = read(file)?;
    let mut draft = was.clone();
    change(&mut draft);
    if draft == was {
        return Ok(was);
    }
    draft.rev = was.rev + 1;
    write_atomically(file, &draft.to_kept().to_string()).map_err(|e| format!("Your draft could not be saved ({e}): {}", file.display()))?;
    Ok(draft)
}

#[cfg(test)]
mod tests {
    use super::*;

    const PATCH: &str =
        "@@ -1,4 +1,5 @@\n one\n-two\n+two!\n+two and a half\n three\n }\n@@ -20,2 +21,3 @@ fn x\n twenty\n+}\n end\n\\ No newline at end of file";

    fn comment(start: i64, code: &[&str]) -> Comment {
        let wire = json!({"id": "c1", "path": "src/a.rs", "side": "new", "startLine": start, "line": start + code.len() as i64 - 1, "code": code, "body": "Why?"});
        Comment::from_wire(&wire).unwrap()
    }

    fn files(patch: &str) -> [Changed<'_>; 1] {
        [Changed { path: "src/a.rs", old_path: Some("src/old.rs"), patch: Some(patch) }]
    }

    #[test]
    fn a_comment_stays_with_its_lines_and_one_whose_lines_went_is_kept() {
        let mut c = comment(2, &["two!", "two and a half"]);
        c.place(&files(PATCH), "h1");
        assert!(c.fits);
        assert_eq!((c.start, c.line, c.from, c.to), (2, 3, End { old: 3, new: 2 }, End { old: 3, new: 3 }));

        // Pushed further down by a later commit.
        let moved = PATCH.replace("@@ -1,4 +1,5 @@", "@@ -1,5 +11,6 @@");
        c.place(&files(&moved), "h2");
        assert_eq!((c.fits, c.start, c.line), (true, 12, 13));

        // Its lines rewritten: kept with its words and its last place.
        c.place(&files("@@ -1 +1 @@\n-a\n+b"), "h3");
        assert_eq!((c.fits, c.start, c.body.as_str(), c.code.len()), (false, 12, "Why?", 2));
        c.place(&[], "h4");
        assert!(!c.fits);
        // And found again when they come back.
        c.place(&files(&moved), "h5");
        assert!(c.fits);
    }

    #[test]
    fn a_comment_is_never_moved_on_a_guess() {
        // A brace elsewhere is not the brace that was meant.
        let mut brace = comment(90, &["}"]);
        brace.place(&files("@@ -1 +1,2 @@\n a\n+}"), "h");
        assert!(!brace.fits);
        // Two places that read the same.
        let mut twice = comment(90, &["return early"]);
        twice.place(&files("@@ -1 +1,3 @@\n+return early\n a\n+return early"), "h");
        assert!(!twice.fits);
        // Lines either side of a gap are not one run.
        let mut gap = comment(5, &["}", "twenty"]);
        gap.place(&files(PATCH), "h");
        assert!(!gap.fits);
        // A removed line is not an added one that reads the same.
        let mut old = Comment { old_side: true, ..comment(2, &["two!"]) };
        old.place(&files(PATCH), "h");
        assert!(!old.fits);
    }

    #[test]
    fn a_renamed_file_keeps_its_comments() {
        let mut c = Comment { path: "src/old.rs".into(), ..comment(2, &["two!"]) };
        c.place(&files(PATCH), "h");
        assert_eq!((c.fits, c.path.as_str()), (true, "src/a.rs"));
    }

    #[test]
    fn a_draft_survives_on_disk_and_a_damaged_one_is_never_written_over() {
        let dir = std::env::temp_dir().join(format!("cs-pr-draft-{}", std::process::id()));
        let file = file_of(&dir, "shop", "git@github.com:acme/shop.git", 7);
        assert_eq!(file, file_of(&dir, "shop", "https://github.com/Acme/shop", 7));
        assert_ne!(file, file_of(&dir, "shop", "https://github.com/other/shop", 7));
        let mut c = comment(2, &["two!"]);
        c.place(&files(PATCH), "h1");
        let kept = change(&file, |d| {
            d.comments.push(c.clone());
            d.summary = "Nearly there".into();
            d.replies.insert("99".into(), json!("Fixed?"));
        })
        .unwrap();
        assert_eq!((kept.rev, load(&file).unwrap()), (1, kept.clone()));
        assert_eq!(kept.comments[0], c);
        assert_eq!(change(&file, |_| ()).unwrap().rev, 1);

        std::fs::write(&file, "{\"rev\":1,").unwrap();
        assert!(load(&file).unwrap_err().contains("could not be read"));
        assert!(change(&file, |d| d.summary = "new".into()).is_err());
        assert_eq!(std::fs::read_to_string(&file).unwrap(), "{\"rev\":1,");
        let _ = std::fs::remove_dir_all(&dir);
    }
}
