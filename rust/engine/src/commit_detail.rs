// One commit as the graph's sheet shows it: its message, identity and parents, the files it
// changed against its first parent with their line counts, and one file's
// diff. A root commit lists everything as added. Reads only.

use std::path::Path;
use std::process::{Command, Stdio};

use serde_json::{json, Map, Value};

const UNIT: char = '\u{1f}';

/// Past this a diff is cut, and the reply says so.
pub const DIFF_CAP: usize = 200_000;

fn git(dir: &Path, args: &[&str]) -> Option<String> {
    let out = Command::new("git").args(args).current_dir(dir).env("GIT_OPTIONAL_LOCKS", "0").stdin(Stdio::null()).output().ok()?;
    out.status.success().then(|| String::from_utf8_lossy(&out.stdout).into_owned())
}

/// A commit-ish git would take, and never an option.
fn rev(hash: &str) -> Result<&str, String> {
    let hash = hash.trim();
    if hash.is_empty() || hash.starts_with('-') || hash.contains(char::is_whitespace) {
        return Err("hash must name a commit".into());
    }
    Ok(hash)
}

/// The `show --format` fields, unit-separated.
pub fn parse_meta(out: &str) -> Option<Map<String, Value>> {
    let f: Vec<&str> = out.splitn(9, UNIT).collect();
    if f.len() < 9 || f[0].trim().is_empty() {
        return None;
    }
    let parents: Vec<&str> = f[6].split_whitespace().collect();
    let mut m = Map::new();
    m.insert("hash".into(), json!(f[0].trim()));
    m.insert("short".into(), json!(f[1]));
    m.insert("author".into(), json!(f[2]));
    m.insert("email".into(), json!(f[3]));
    m.insert("date".into(), json!(f[4]));
    m.insert("relative".into(), json!(f[5]));
    m.insert("parents".into(), json!(parents));
    m.insert("subject".into(), json!(f[7]));
    m.insert("body".into(), json!(f[8].trim_end()));
    Some(m)
}

/// `--name-status -z`, a rename's score dropped.
pub fn parse_name_status(z: &str) -> Vec<(String, String, Option<String>)> {
    let parts: Vec<&str> = z.split('\0').collect();
    let mut out = Vec::new();
    let mut i = 0;
    while i < parts.len() {
        let code = parts[i];
        if code.is_empty() {
            i += 1;
            continue;
        }
        let letter = &code[..1];
        if (letter == "R" || letter == "C") && i + 2 < parts.len() {
            out.push((letter.to_string(), parts[i + 2].to_string(), Some(parts[i + 1].to_string())));
            i += 3;
        } else if i + 1 < parts.len() {
            out.push((letter.to_string(), parts[i + 1].to_string(), None));
            i += 2;
        } else {
            break;
        }
    }
    out
}

/// Path to (added, deleted), none for a binary file.
pub fn parse_numstat(z: &str) -> Vec<(String, Option<(i64, i64)>)> {
    let parts: Vec<&str> = z.split('\0').collect();
    let mut out = Vec::new();
    let mut i = 0;
    while i < parts.len() {
        let rec = parts[i].trim_start_matches('\n');
        i += 1;
        if rec.is_empty() {
            continue;
        }
        let mut cols = rec.splitn(3, '\t');
        let (Some(a), Some(d), Some(rest)) = (cols.next(), cols.next(), cols.next()) else { continue };
        // A rename leaves the path empty and gives old then new after it.
        let path = if rest.is_empty() && i + 1 < parts.len() {
            i += 2;
            parts[i - 1].to_string()
        } else {
            rest.to_string()
        };
        let counts = a.parse::<i64>().ok().zip(d.parse::<i64>().ok());
        out.push((path, counts));
    }
    out
}

fn status_word(letter: &str) -> &'static str {
    match letter {
        "A" => "added",
        "D" => "deleted",
        "R" => "renamed",
        "M" => "modified",
        _ => "other",
    }
}

/// The `commitDetail` reply for [hash] in [top], or why there is none.
pub fn detail(top: &Path, hash: &str) -> Result<Value, String> {
    let hash = rev(hash)?;
    let fmt = format!("--format=%H{UNIT}%h{UNIT}%an{UNIT}%ae{UNIT}%ad{UNIT}%ar{UNIT}%P{UNIT}%s{UNIT}%b");
    let meta = git(top, &["show", "--no-patch", "--no-color", "--date=iso-strict", &fmt, hash, "--"])
        .and_then(|out| parse_meta(&out))
        .ok_or_else(|| format!("Could not read commit {hash}."))?;
    let full = meta["hash"].as_str().unwrap_or(hash).to_string();
    let first = meta["parents"].as_array().and_then(|p| p.first()).and_then(Value::as_str).map(String::from);
    let stat = |mode: &str| -> String {
        match &first {
            Some(parent) => git(top, &["diff", "--no-color", mode, "-z", "-M", parent, &full]),
            None => git(top, &["show", "--no-color", "--format=", mode, "-z", "-M", &full]),
        }
        .unwrap_or_default()
    };
    let counts = parse_numstat(&stat("--numstat"));
    let files: Vec<Value> = parse_name_status(&stat("--name-status"))
        .into_iter()
        .map(|(letter, path, old)| {
            let mut f = json!({"status": status_word(&letter), "path": path});
            if let Some(old) = old {
                f["oldPath"] = json!(old);
            }
            match counts.iter().find(|(p, _)| *p == path).map(|(_, c)| *c) {
                Some(Some((added, deleted))) => {
                    f["added"] = json!(added);
                    f["deleted"] = json!(deleted);
                }
                Some(None) => f["binary"] = json!(true),
                None => {}
            }
            f
        })
        .collect();
    let mut out = Map::new();
    out.insert("type".into(), json!("commitDetail"));
    out.extend(meta);
    out.insert("files".into(), json!(files));
    Ok(Value::Object(out))
}

/// The `commitFileDiff` reply: [path] in [hash] against its first parent
/// ([old] for a rename), cut at [DIFF_CAP].
pub fn file_diff(top: &Path, hash: &str, path: &str, old: Option<&str>) -> Result<Value, String> {
    let hash = rev(hash)?;
    if path.is_empty() || path.starts_with('-') {
        return Err("path must name a file".into());
    }
    let parent = git(top, &["rev-parse", "-q", "--verify", &format!("{hash}^1")]).map(|p| p.trim().to_string());
    let text = match parent.filter(|p| !p.is_empty()) {
        Some(parent) => {
            let mut args = vec!["diff", "--no-color", "-M", parent.as_str(), hash, "--"];
            if let Some(old) = old.filter(|o| *o != path && !o.is_empty()) {
                args.push(old);
            }
            args.push(path);
            git(top, &args)
        }
        None => git(top, &["show", "--no-color", "--format=", hash, "--", path]),
    }
    .unwrap_or_default();
    let cut = text.len() > DIFF_CAP;
    let mut end = text.len().min(DIFF_CAP);
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    Ok(json!({"type": "commitFileDiff", "path": path, "text": &text[..end], "cut": cut}))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sh(dir: &Path, args: &[&str]) {
        let ok = Command::new("git").args(args).current_dir(dir).output().unwrap().status.success();
        assert!(ok, "git {args:?}");
    }

    #[test]
    fn name_status_and_numstat_read_renames() {
        let ns = parse_name_status("M\0a.txt\0R087\0old.txt\0new.txt\0A\0b.bin\0");
        assert_eq!(ns[1], ("R".into(), "new.txt".into(), Some("old.txt".into())));
        assert_eq!(ns.len(), 3);
        let num = parse_numstat("1\t2\ta.txt\x003\t0\t\0old.txt\0new.txt\0-\t-\tb.bin\0");
        assert_eq!(num, vec![("a.txt".into(), Some((1, 2))), ("new.txt".into(), Some((3, 0))), ("b.bin".into(), None)]);
    }

    #[test]
    fn a_commit_reads_its_message_files_and_diff_and_a_root_lists_all_added() {
        let dir = std::env::temp_dir().join(format!("cs-commit-detail-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        sh(&dir, &["init", "-q", "-b", "main"]);
        sh(&dir, &["config", "user.email", "t@example.com"]);
        sh(&dir, &["config", "user.name", "T"]);
        std::fs::write(dir.join("a.txt"), "one\n").unwrap();
        sh(&dir, &["add", "."]);
        sh(&dir, &["commit", "-q", "-m", "first"]);
        std::fs::write(dir.join("a.txt"), "one\ntwo\n").unwrap();
        std::fs::write(dir.join("b.txt"), "b\n").unwrap();
        sh(&dir, &["add", "."]);
        sh(&dir, &["commit", "-q", "-m", "second", "-m", "the body"]);

        let d = detail(&dir, "HEAD").unwrap();
        assert_eq!(d["subject"], "second");
        assert_eq!(d["body"], "the body");
        assert_eq!(d["author"], "T");
        assert_eq!(d["parents"].as_array().unwrap().len(), 1);
        let files = d["files"].as_array().unwrap();
        assert_eq!(files.len(), 2);
        assert_eq!(files[0]["path"], "a.txt");
        assert_eq!(files[0]["status"], "modified");
        assert_eq!(files[0]["added"], 1);
        assert_eq!(files[1]["status"], "added");

        let root = detail(&dir, "HEAD~1").unwrap();
        assert_eq!(root["parents"].as_array().unwrap().len(), 0);
        assert_eq!(root["files"][0]["status"], "added");

        let diff = file_diff(&dir, "HEAD", "a.txt", None).unwrap();
        assert!(diff["text"].as_str().unwrap().contains("+two"));
        assert!(file_diff(&dir, "HEAD~1", "a.txt", None).unwrap()["text"].as_str().unwrap().contains("+one"));
        assert!(detail(&dir, "--all").is_err());
        assert!(detail(&dir, "nope").is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
