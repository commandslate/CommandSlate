// Reviewing a thread's work from the phone: per-repo counts, the
// changed lines since the base, and the Explorer's tree, a file and a name
// search inside the thread's own checkouts.
//
// Reads only. No path leaves: repos are named by folder leaf, every other
// path is relative to a checkout and resolved inside it (a link out of it is
// refused), and every line is scrubbed. The door checks each answer as the
// relay does.

use std::path::{Path, PathBuf};
use std::sync::OnceLock;

use base64::Engine as _;
use regex::Regex;
use serde_json::{json, Map, Value};

use crate::chat::dart_trim;
use crate::link_chat_feed::browse_roots;
use crate::link_snapshot::{looks_like_absolute_path, scrub_absolute_paths, JS_WS_CLASS};
use crate::threads::{case_insensitive, read_threads};
use crate::worktrees::normalize_folder;

pub const MAX_DIFF_FILE_CHARS: usize = 8000;
pub const MAX_DIFF_TOTAL_CHARS: usize = 32000;
pub const MAX_DIFF_LINE_CHARS: usize = 240;

pub const MAX_FILE_PATH_CHARS: usize = 500;
pub const MAX_FILE_NAME_CHARS: usize = 240;
pub const MAX_FILE_ENTRIES: usize = 500;
pub const MAX_FILE_SEARCH_HITS: usize = 200;
pub const MAX_FILE_QUERY_CHARS: usize = 200;
pub const MAX_FILE_TEXT_CHARS: usize = 96000;
pub const MAX_FILE_IMAGE_CHARS: usize = 380000;
/// A text file past this is not read at all: the phone is told its size.
pub const MAX_FILE_READ_BYTES: u64 = 2 * 1024 * 1024;
/// Paths walked for a search when the checkout is not a git repo.
pub const MAX_SEARCH_WALK: usize = 50000;

/// The frame caps, each under the relay's own.
pub const DIFF_FRAME_MAX_BYTES: usize = 46 * 1024;
pub const FILES_FRAME_MAX_BYTES: usize = 90 * 1024;

/// Never listed, opened or searched: git's own store and the board's marker.
pub(crate) const HIDDEN_NAMES: [&str; 2] = [".git", ".commandslate-worktree.json"];

pub(crate) fn u16_len(s: &str) -> usize {
    s.encode_utf16().count()
}

fn is_dart_space(c: char) -> bool {
    dart_trim(c.encode_utf8(&mut [0; 4])).is_empty()
}

/// The first [n] UTF-16 units, cut on a char boundary.
pub(crate) fn take_u16(s: &str, n: usize) -> &str {
    let mut units = 0;
    for (i, c) in s.char_indices() {
        units += c.len_utf16();
        if units > n {
            return &s[..i];
        }
    }
    s
}

/// At most [max] UTF-16 units, an ellipsis marking a cut.
pub(crate) fn cut(text: &str, max: usize) -> String {
    if u16_len(text) <= max {
        return text.into();
    }
    format!("{}…", take_u16(text, max - 1).trim_end_matches(is_dart_space))
}

pub fn folder_leaf(path: &str) -> String {
    let mut s = path.replace('\\', "/");
    while s.len() > 1 && s.ends_with('/') {
        s.pop();
    }
    s.rsplit('/').next().unwrap_or("").to_string()
}

pub(crate) fn fit_repo_name(raw: &str) -> String {
    let leaf = folder_leaf(dart_trim(raw));
    if leaf.is_empty() {
        "repo".into()
    } else {
        leaf
    }
}

// The thread.

/// A created worktree carries its base.
#[derive(Clone, Debug)]
pub struct Worktree {
    /// The folder normalized (lowercased): a key to match on, not a path.
    pub folder: String,
    /// The folder as the record spells it: where to run git. On a
    /// case-sensitive disk the lowercased [folder] may not exist.
    pub dir: String,
    pub path: String,
    pub branch: String,
    pub base_branch: Option<String>,
}

/// The record's worktrees, at most one per folder, first wins.
pub fn worktrees_of(record: &Value) -> Vec<Worktree> {
    let mut seen = std::collections::HashSet::new();
    let Some(list) = record.get("worktrees").and_then(Value::as_array) else {
        return Vec::new();
    };
    list.iter()
        .filter_map(|w| {
            let s = |k: &str| w.get(k).and_then(Value::as_str).filter(|s| !s.is_empty());
            let dir = crate::worktrees::worktree_dir(record, s("folder")?);
            let folder = normalize_folder(&dir);
            let (path, branch) = (s("path")?.to_string(), s("branch")?.to_string());
            let created = w.get("provenance").and_then(Value::as_str) != Some("observed");
            let base_branch = match (s("baseBranch"), s("baseCommit")) {
                (Some(b), Some(_)) if created => Some(b.to_string()),
                _ => None,
            };
            seen.insert(folder.clone()).then_some(Worktree { folder, dir, path, branch, base_branch })
        })
        .collect()
}

/// The first record with [thread_id] on the workspace, or None.
pub fn find_record(workspace_dir: &Path, thread_id: &str) -> Option<Value> {
    read_threads(workspace_dir).ok()?.into_iter().find(|r| {
        let nonempty = |k: &str| r.get(k).and_then(Value::as_str).is_some_and(|s| !s.is_empty());
        nonempty("id") && nonempty("dir") && r["id"].as_str() == Some(thread_id)
    })
}

// Git, reads only.

pub(crate) struct GitRun {
    pub ok: bool,
    pub out: String,
}

pub(crate) fn git(dir: &str, args: &[&str]) -> GitRun {
    let args: Vec<String> = args.iter().map(|a| a.to_string()).collect();
    match crate::git::read(dir, &args) {
        Ok(o) => GitRun { ok: o.exit_code == 0, out: String::from_utf8_lossy(&o.stdout).into_owned() },
        Err(_) => GitRun { ok: false, out: String::new() },
    }
}

// The frames.

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Code {
    NotFound,
    Failed,
}

impl Code {
    pub fn wire(self) -> &'static str {
        match self {
            Code::NotFound => "not_found",
            Code::Failed => "failed",
        }
    }
}

pub(crate) fn head(kind: &str, id: &str, ok: bool, code: Option<Code>) -> Map<String, Value> {
    let mut m = Map::new();
    m.insert("type".into(), kind.into());
    m.insert("clientMsgId".into(), id.into());
    m.insert("ok".into(), ok.into());
    if let Some(c) = code {
        m.insert("code".into(), c.wire().into());
    }
    m
}

pub fn files_frame(id: &str, ok: bool, repo: &str, path: &str, code: Option<Code>, entries: Vec<Value>, truncated: bool) -> Value {
    let mut m = head("thread.files.result", id, ok, code);
    m.insert("repo".into(), repo.into());
    m.insert("path".into(), path.into());
    m.insert("entries".into(), entries.into());
    m.insert("truncated".into(), truncated.into());
    Value::Object(m)
}

/// A file result frame's optional half.
#[derive(Default)]
pub struct FileBody {
    pub kind: Option<&'static str>,
    pub size: Option<u64>,
    pub text: Option<String>,
    pub mime: Option<&'static str>,
    pub data: Option<String>,
    pub truncated: bool,
}

pub fn file_frame(id: &str, ok: bool, repo: &str, path: &str, code: Option<Code>, body: FileBody) -> Value {
    let mut m = head("thread.file.result", id, ok, code);
    m.insert("repo".into(), repo.into());
    m.insert("path".into(), path.into());
    if let Some(k) = body.kind {
        m.insert("kind".into(), k.into());
    }
    if let Some(s) = body.size {
        m.insert("size".into(), s.into());
    }
    if let Some(t) = body.text {
        m.insert("text".into(), t.into());
    }
    if let Some(mime) = body.mime {
        m.insert("mime".into(), mime.into());
    }
    if let Some(d) = body.data {
        m.insert("data".into(), d.into());
    }
    if body.truncated {
        m.insert("truncated".into(), true.into());
    }
    Value::Object(m)
}

pub fn search_frame(id: &str, ok: bool, repo: &str, query: &str, code: Option<Code>, paths: Vec<String>, truncated: bool) -> Value {
    let mut m = head("thread.files.search.result", id, ok, code);
    m.insert("repo".into(), repo.into());
    m.insert("query".into(), query.into());
    m.insert("paths".into(), paths.into());
    m.insert("truncated".into(), truncated.into());
    Value::Object(m)
}

/// Where a chat's file reference is. A miss names no repo and no path.
pub fn locate_frame(id: &str, ok: bool, code: Option<Code>, found: Option<(&str, &str, bool)>) -> Value {
    let mut m = head("thread.file.locate.result", id, ok, code);
    if let Some((repo, path, dir)) = found {
        m.insert("repo".into(), repo.into());
        m.insert("path".into(), path.into());
        m.insert("dir".into(), dir.into());
    }
    Value::Object(m)
}

pub(crate) fn bytes(frame: &Value) -> usize {
    crate::protocol::dart_json(frame).len()
}

// The reads.

/// The phone link's thread work and file reads, for one
/// workspace read fresh each time: it may switch under a live link.
pub struct ThreadWork {
    pub workspace_dir: Box<dyn Fn() -> Option<PathBuf> + Send + Sync>,
    /// Read in place of any thread's record (`threads::folder_record`): a
    /// project's main checkout, with no thread.
    pub record: Option<Value>,
}

impl ThreadWork {
    pub(crate) fn record(&self, thread_id: &str) -> Option<Value> {
        if let Some(record) = &self.record {
            return Some(record.clone());
        }
        let dir = (self.workspace_dir)()?;
        if dir.as_os_str().is_empty() {
            return None;
        }
        find_record(&dir, thread_id)
    }

    /// A checkout of the thread's by its repo's name: its folder and the name.
    pub(crate) fn root(&self, thread: &str, repo: &str) -> Option<(String, String)> {
        let record = self.record(thread)?;
        let wanted = dart_trim(repo).to_lowercase();
        browse_roots(&record).into_iter().find(|r| r.name.to_lowercase() == wanted).map(|r| (r.dir, r.name))
    }

    /// Where [path], a file its chat named, is among the thread's checkouts.
    /// Led by a repo's name (what the chat scrub writes for an absolute path
    /// inside a checkout) it is looked up in that repo first; otherwise, and
    /// then, under each checkout in turn.
    pub fn locate(&self, id: &str, thread: &str, path: &str) -> Value {
        let miss = || locate_frame(id, false, Some(Code::NotFound), None);
        let rel = fit_relative_path(path);
        let (Some(record), Some(rel)) = (self.record(thread), rel) else {
            return miss();
        };
        if rel.is_empty() {
            return miss();
        }
        let all = browse_roots(&record);
        let (lead, rest) = match rel.find('/') {
            Some(at) => (&rel[..at], &rel[at + 1..]),
            None => (rel.as_str(), ""),
        };
        let lead = lead.to_lowercase();
        let mut candidates: Vec<(&crate::link_chat::Root, &str)> = all.iter().filter(|r| r.name.to_lowercase() == lead).map(|r| (r, rest)).collect();
        candidates.extend(all.iter().map(|r| (r, rel.as_str())));
        for (root, inside) in candidates {
            let Some(target) = resolve_inside_checkout(&root.dir, inside) else {
                continue;
            };
            let Ok(meta) = std::fs::metadata(&target) else {
                continue;
            };
            if !meta.is_file() && !meta.is_dir() {
                continue;
            }
            return locate_frame(id, true, None, Some((&root.name, inside, meta.is_dir())));
        }
        miss()
    }

    /// One folder: folders first, then files, each by name.
    pub fn list(&self, id: &str, thread: &str, repo: &str, path: &str) -> Value {
        let rel = fit_relative_path(path).unwrap_or_default();
        let miss = |code: Code, name: Option<&str>| {
            let repo = name.map_or_else(|| fit_repo_name(repo), str::to_string);
            files_frame(id, false, &repo, &rel, Some(code), Vec::new(), false)
        };
        let Some((dir, name)) = self.root(thread, repo) else {
            return miss(Code::NotFound, None);
        };
        let target = resolve_inside_checkout(&dir, path);
        let Some(target) = target.filter(|t| t.is_dir()) else {
            return miss(Code::NotFound, Some(&name));
        };
        let real_root = real(Path::new(&dir));
        let Ok(read) = std::fs::read_dir(&target) else {
            return miss(Code::Failed, Some(&name));
        };
        let mut dirs = Vec::new();
        let mut files = Vec::new();
        for e in read {
            let Ok(e) = e else {
                return miss(Code::Failed, Some(&name));
            };
            let entry_name = e.file_name().to_string_lossy().into_owned();
            if HIDDEN_NAMES.contains(&entry_name.as_str()) || !fits_name(&entry_name) {
                continue;
            }
            let Ok(mut meta) = std::fs::symlink_metadata(e.path()) else {
                continue;
            };
            if meta.file_type().is_symlink() {
                // A link is listed only when it lands inside the checkout.
                let inside = real(&e.path()).zip(real_root.as_ref()).is_some_and(|(r, root)| is_inside(root, &r));
                if !inside {
                    continue;
                }
                let Ok(m) = std::fs::metadata(e.path()) else {
                    continue;
                };
                meta = m;
            }
            if meta.is_dir() {
                dirs.push((entry_name, None));
            } else if meta.is_file() {
                let size = std::fs::metadata(e.path()).ok().map(|m| m.len());
                files.push((entry_name, size));
            }
        }
        let by_name = |a: &(String, Option<u64>), b: &(String, Option<u64>)| a.0.to_lowercase().encode_utf16().cmp(b.0.to_lowercase().encode_utf16());
        dirs.sort_by(by_name);
        files.sort_by(by_name);
        let mut entries: Vec<Value> = dirs
            .into_iter()
            .map(|(n, _)| json!({"name": n, "dir": true}))
            .chain(files.into_iter().map(|(n, size)| match size {
                Some(s) => json!({"name": n, "dir": false, "size": s}),
                None => json!({"name": n, "dir": false}),
            }))
            .collect();
        let mut truncated = false;
        if entries.len() > MAX_FILE_ENTRIES {
            entries.truncate(MAX_FILE_ENTRIES);
            truncated = true;
        }
        loop {
            let frame = files_frame(id, true, &name, &rel, None, entries.clone(), truncated);
            if entries.is_empty() || bytes(&frame) <= FILES_FRAME_MAX_BYTES {
                return frame;
            }
            entries.truncate((entries.len() as f64 * 0.9).floor() as usize);
            truncated = true;
        }
    }

    /// One file, as the phone can draw it: text (scrubbed), markdown, a
    /// raster image, or only its size.
    pub fn read(&self, id: &str, thread: &str, repo: &str, path: &str) -> Value {
        let rel = fit_relative_path(path);
        let rel_text = rel.clone().unwrap_or_default();
        let miss = |code: Code, name: Option<&str>| {
            let repo = name.map_or_else(|| fit_repo_name(repo), str::to_string);
            file_frame(id, false, &repo, &rel_text, Some(code), FileBody::default())
        };
        let Some((dir, name)) = self.root(thread, repo) else {
            return miss(Code::NotFound, None);
        };
        let target = rel.as_deref().filter(|r| !r.is_empty()).and_then(|r| resolve_inside_checkout(&dir, r));
        let Some(target) = target.filter(|t| t.is_file()) else {
            return miss(Code::NotFound, Some(&name));
        };
        let rel = rel.unwrap();
        let answer = |body: FileBody| file_frame(id, true, &name, &rel, None, body);
        let Ok(size) = std::fs::metadata(&target).map(|m| m.len()) else {
            return miss(Code::Failed, Some(&name));
        };
        let sized = |kind| FileBody { kind: Some(kind), size: Some(size), ..Default::default() };
        if let Some(mime) = image_mime_for(&rel) {
            if size.div_ceil(3) * 4 > MAX_FILE_IMAGE_CHARS as u64 {
                return answer(sized("too_large"));
            }
            let Ok(data) = std::fs::read(&target) else {
                return miss(Code::Failed, Some(&name));
            };
            if !image_bytes_match(mime, &data) {
                return answer(sized("binary"));
            }
            return answer(FileBody { mime: Some(mime), data: Some(base64::engine::general_purpose::STANDARD.encode(&data)), ..sized("image") });
        }
        if size > MAX_FILE_READ_BYTES {
            return answer(sized("too_large"));
        }
        let Ok(data) = std::fs::read(&target) else {
            return miss(Code::Failed, Some(&name));
        };
        if data.contains(&0) {
            return answer(sized("binary"));
        }
        let Ok(decoded) = String::from_utf8(data) else {
            return answer(sized("binary"));
        };
        let (text, cut) = fit_file_text(&decoded);
        let ext = extension(&rel).to_lowercase();
        let kind = if ext == ".md" || ext == ".markdown" { "markdown" } else { "text" };
        answer(FileBody { text: Some(text), truncated: cut, ..sized(kind) })
    }

    /// Files in one checkout whose path matches [query], best first: the
    /// name starting with it, then containing it, then the path containing
    /// it, then its letters in order. Shorter paths first within each.
    pub fn search(&self, id: &str, thread: &str, repo: &str, query: &str) -> Value {
        let q = dart_trim(query);
        let fitted = take_u16(q, MAX_FILE_QUERY_CHARS);
        let root = self.root(thread, repo);
        let Some((dir, name)) = root.filter(|_| !q.is_empty()) else {
            let repo = self.root(thread, repo).map_or_else(|| fit_repo_name(repo), |(_, n)| n);
            return search_frame(id, false, &repo, fitted, Some(Code::NotFound), Vec::new(), false);
        };
        let needle: Vec<u16> = q.to_lowercase().encode_utf16().collect();
        let needle_text = q.to_lowercase();
        let mut ranked: Vec<(u8, String)> = Vec::new();
        for path in all_files(&dir) {
            let lower = path.to_lowercase();
            let base = lower.rsplit('/').next().unwrap_or("");
            let rank = if base.starts_with(&needle_text) {
                0
            } else if base.contains(&needle_text) {
                1
            } else if lower.contains(&needle_text) {
                2
            } else if subsequence(&needle, &lower.encode_utf16().collect::<Vec<_>>()) {
                3
            } else {
                continue;
            };
            ranked.push((rank, path));
        }
        ranked.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| u16_len(&a.1).cmp(&u16_len(&b.1))).then_with(|| a.1.encode_utf16().cmp(b.1.encode_utf16())));
        let truncated = ranked.len() > MAX_FILE_SEARCH_HITS;
        let paths = ranked.into_iter().take(MAX_FILE_SEARCH_HITS).map(|(_, p)| p).collect();
        search_frame(id, true, &name, fitted, None, paths, truncated)
    }

    /// The lines in one checkout's files that hold [query]. The engine's own
    /// read: the phone link has no content search.
    pub fn grep(&self, id: &str, thread: &str, repo: &str, query: &str) -> Value {
        let q = dart_trim(query);
        let fitted = take_u16(q, MAX_FILE_QUERY_CHARS);
        let Some((dir, name)) = self.root(thread, repo) else {
            let mut m = head("thread.files.grep.result", id, false, Some(Code::NotFound));
            m.insert("repo".into(), fit_repo_name(repo).into());
            m.insert("query".into(), fitted.into());
            return Value::Object(m);
        };
        let (matches, truncated) = crate::content_search::search(&dir, &all_files(&dir), fitted);
        let mut m = head("thread.files.grep.result", id, true, None);
        m.insert("repo".into(), name.into());
        m.insert("query".into(), fitted.into());
        m.insert("matches".into(), matches.into());
        m.insert("truncated".into(), truncated.into());
        Value::Object(m)
    }
}

/// Every file in the checkout, relative: git's tracked and untracked
/// unignored files, or a walk when it is not a repo.
fn all_files(dir: &str) -> Vec<String> {
    let hidden = |p: &str| p.split('/').any(|s| HIDDEN_NAMES.contains(&s));
    let r = git(dir, &["ls-files", "-z", "--cached", "--others", "--exclude-standard"]);
    if r.ok {
        let mut seen = std::collections::HashSet::new();
        return r.out.split('\0').filter_map(fit_relative_path).filter(|p| !p.is_empty() && !hidden(p) && seen.insert(p.clone())).collect();
    }
    let mut out = Vec::new();
    let mut walked = 0;
    let mut stack = vec![PathBuf::from(dir)];
    'walk: while let Some(at) = stack.pop() {
        let Ok(read) = std::fs::read_dir(&at) else {
            // What was walked before the failure is still worth searching.
            continue;
        };
        for e in read.flatten() {
            walked += 1;
            if walked > MAX_SEARCH_WALK {
                break 'walk;
            }
            let Ok(t) = e.file_type() else { continue };
            if t.is_dir() {
                stack.push(e.path());
                continue;
            }
            if !t.is_file() {
                continue;
            }
            let Ok(rel) = e.path().strip_prefix(dir).map(|p| p.to_string_lossy().replace('\\', "/")) else {
                continue;
            };
            if let Some(p) = fit_relative_path(&rel).filter(|p| !p.is_empty() && !hidden(p)) {
                out.push(p);
            }
        }
    }
    out
}

fn subsequence(needle: &[u16], hay: &[u16]) -> bool {
    let mut i = 0;
    for c in hay {
        if i < needle.len() && *c == needle[i] {
            i += 1;
        }
    }
    i == needle.len()
}

fn fits_name(name: &str) -> bool {
    !name.is_empty()
        && u16_len(name) <= MAX_FILE_NAME_CHARS
        && name != "."
        && name != ".."
        && !name.contains('/')
        && !name.contains('\\')
        && !name.chars().any(|c| (c as u32) < 0x20)
}

/// `p.extension`: the last `.` part of the leaf, none for a leading dot.
fn extension(path: &str) -> &str {
    let leaf = path.rsplit('/').next().unwrap_or(path);
    match leaf.rfind('.') {
        Some(at) if at > 0 => &leaf[at..],
        _ => "",
    }
}

// The rules.

/// [raw] as a path inside a checkout with `/` between
/// its parts, or None when it is absolute, climbs out, or has an empty or
/// `.` part. Empty is the checkout's root.
pub fn fit_relative_path(raw: &str) -> Option<String> {
    let path = dart_trim(raw);
    if path.is_empty() {
        return Some(String::new());
    }
    if u16_len(path) > MAX_FILE_PATH_CHARS || path.contains('\\') || path.chars().any(|c| (c as u32) < 0x20) {
        return None;
    }
    let drive = path.as_bytes().first().is_some_and(u8::is_ascii_alphabetic) && path.as_bytes().get(1) == Some(&b':');
    if path.starts_with('/') || path.starts_with('~') || drive {
        return None;
    }
    if looks_like_absolute_path(path) {
        return None;
    }
    if path.split('/').any(|s| s.is_empty() || s == "." || s == "..") {
        return None;
    }
    Some(path.into())
}

pub(crate) fn real(path: &Path) -> Option<PathBuf> {
    std::fs::canonicalize(path).ok()
}

/// [path] is [root] or under it, case folded where the file
/// system folds it.
pub(crate) fn is_inside(root: &Path, path: &Path) -> bool {
    let fold = |p: &Path| {
        let s = p.to_string_lossy().into_owned();
        if case_insensitive() || cfg!(windows) {
            s.to_lowercase()
        } else {
            s
        }
    };
    let (a, b) = (fold(root), fold(path));
    let sep = std::path::MAIN_SEPARATOR;
    a == b || b.starts_with(&format!("{}{sep}", a.trim_end_matches(sep)))
}

/// The path [relative] names under [checkout], or
/// None when it is not a fit path, names a hidden part, or resolves (through
/// a link) to somewhere outside the checkout.
pub fn resolve_inside_checkout(checkout: &str, relative: &str) -> Option<PathBuf> {
    let rel = fit_relative_path(relative)?;
    if !rel.is_empty() && rel.split('/').any(|s| HIDDEN_NAMES.contains(&s)) {
        return None;
    }
    let mut joined = PathBuf::from(checkout);
    if !rel.is_empty() {
        joined.extend(rel.split('/'));
    }
    let real_root = real(Path::new(checkout))?;
    let target = real(&joined)?;
    is_inside(&real_root, &target).then_some(joined)
}

/// A raster image the phone can draw, by extension.
pub fn image_mime_for(path: &str) -> Option<&'static str> {
    match extension(path).to_lowercase().as_str() {
        ".png" => Some("image/png"),
        ".jpg" | ".jpeg" => Some("image/jpeg"),
        ".gif" => Some("image/gif"),
        ".webp" => Some("image/webp"),
        _ => None,
    }
}

/// An extension alone is not trusted to say what a
/// file is.
pub fn image_bytes_match(mime: &str, bytes: &[u8]) -> bool {
    let starts = |sig: &[u8], at: usize| bytes.get(at..at + sig.len()) == Some(sig);
    match mime {
        "image/png" => starts(&[0x89, 0x50, 0x4E, 0x47], 0),
        "image/jpeg" => starts(&[0xFF, 0xD8, 0xFF], 0),
        "image/gif" => starts(&[0x47, 0x49, 0x46, 0x38], 0),
        "image/webp" => starts(&[0x52, 0x49, 0x46, 0x46], 0) && starts(&[0x57, 0x45, 0x42, 0x50], 8),
        _ => false,
    }
}

/// A path-like string in file text, as the relay guards it.
fn relay_file_text_path_like() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        let source = r#"(^|[\s"'(=])([A-Za-z]:[\\/]|~[\\/]|\\\\[A-Za-z0-9][^\\\s]*\\|/(Users|home|root|mnt|media|var|etc|opt|srv|tmp|Volumes)/)"#;
        Regex::new(&source.replace(r"\s", JS_WS_CLASS)).unwrap()
    })
}

/// Line endings made `\n`, every line scrubbed of
/// absolute paths (one the scrub cannot clear is blanked to `…`), and cut at
/// [MAX_FILE_TEXT_CHARS] on a line end.
pub fn fit_file_text(raw: &str) -> (String, bool) {
    let normal = raw.replace("\r\n", "\n").replace('\r', "\n");
    let mut out = String::new();
    let mut length = 0;
    for (i, line) in normal.split('\n').enumerate() {
        let mut line = line.to_string();
        if looks_like_absolute_path(&line) {
            line = scrub_absolute_paths(&line);
        }
        if looks_like_absolute_path(&line) || relay_file_text_path_like().is_match(&line) {
            line = "…".into();
        }
        let extra = usize::from(i != 0) + u16_len(&line);
        if length + extra > MAX_FILE_TEXT_CHARS {
            return (out, true);
        }
        if i > 0 {
            out.push('\n');
        }
        out.push_str(&line);
        length += extra;
    }
    (out, false)
}

// The checks, as the relay checks them.

// The plugin.
