//! `git diff` between two trees, a tree and the index or working tree, or the
//! index and the working tree: `--numstat`, `--name-status`, `--name-only`,
//! `--shortstat`, `--quiet` and the unified patch, with git's rename
//! detection and rename scores. Also `--no-index` of one file against
//! `/dev/null`, the shape untracked files are counted with.

use anyhow::Result;
use gix::bstr::{BStr, BString, ByteSlice};
use gix::diff::blob::{Algorithm, Diff, InternedInput};
use gix::objs::tree::{EntryKind, EntryMode};
use gix::ObjectId;

use super::files::{literal_spec, spec_matches};
use super::quote::c_style;
use super::revs::{resolve, RevErr};
use super::{quote_path_config, Ctx, Out};
use crate::engine::{head_tree, overlay_tree};

#[derive(Clone, Copy, PartialEq, Eq)]
enum Format {
    Patch,
    Numstat,
    NameStatus,
    NameOnly,
    Shortstat,
    Quiet,
}

struct Opts {
    format: Format,
    z: bool,
    renames: Option<u32>,
    cached: bool,
    context: usize,
    no_color: bool,
    exit_code: bool,
    no_index: bool,
    filter: Option<String>,
    revs: Vec<String>,
    paths: Vec<String>,
}

const MAX_SCORE: u32 = 60000;
const DEFAULT_RENAME_SCORE: u32 = 30000;

/// `-M50%`, `-M5` (git reads a bare digit as tenths) or `-M`.
fn rename_score(arg: &str) -> Option<u32> {
    if arg.is_empty() {
        return Some(DEFAULT_RENAME_SCORE);
    }
    let (digits, percent) = match arg.strip_suffix('%') {
        Some(d) => (d, true),
        None => (arg, false),
    };
    if digits.is_empty() || !digits.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let n: u64 = digits.parse().ok()?;
    let score = if percent {
        n * MAX_SCORE as u64 / 100
    } else {
        // "-M5" is 0.5, "-M50" is 0.50: digits are a decimal fraction.
        n * MAX_SCORE as u64 / 10u64.pow(digits.len() as u32)
    };
    Some(score.min(MAX_SCORE as u64) as u32)
}

fn parse(args: &[String]) -> Option<Opts> {
    let mut o = Opts {
        format: Format::Patch,
        z: false,
        renames: Some(DEFAULT_RENAME_SCORE),
        cached: false,
        context: 3,
        no_color: false,
        exit_code: false,
        no_index: false,
        filter: None,
        revs: Vec::new(),
        paths: Vec::new(),
    };
    let mut formats = 0;
    let mut iter = args.iter();
    while let Some(a) = iter.next() {
        let mut set = |f: Format| {
            o.format = f;
            formats += 1;
        };
        match a.as_str() {
            "--numstat" => set(Format::Numstat),
            "--name-status" => set(Format::NameStatus),
            "--name-only" => set(Format::NameOnly),
            "--shortstat" => set(Format::Shortstat),
            "--quiet" => set(Format::Quiet),
            "-p" | "--patch" => {}
            "-z" => o.z = true,
            "--no-renames" => o.renames = None,
            "--cached" | "--staged" => o.cached = true,
            "--no-color" => o.no_color = true,
            "--no-ext-diff" => {}
            "--exit-code" => o.exit_code = true,
            "--no-index" => o.no_index = true,
            "--" => {
                o.paths.extend(iter.by_ref().cloned());
            }
            s if s.starts_with("-M") => o.renames = Some(rename_score(&s[2..])?),
            s if s.starts_with("--find-renames") => {
                let rest = s.strip_prefix("--find-renames")?;
                o.renames = Some(match rest.strip_prefix('=') {
                    Some(v) => rename_score(v)?,
                    None if rest.is_empty() => DEFAULT_RENAME_SCORE,
                    None => return None,
                });
            }
            s if s.starts_with("--unified=") => o.context = s["--unified=".len()..].parse().ok()?,
            s if s.starts_with("-U") && s.len() > 2 => o.context = s[2..].parse().ok()?,
            s if s.starts_with("--diff-filter=") => {
                let f = &s["--diff-filter=".len()..];
                if f.is_empty() || !f.bytes().all(|b| b"ACDMRTU".contains(&b)) {
                    return None;
                }
                o.filter = Some(f.to_string());
            }
            s if s.starts_with('-') => return None,
            s => o.revs.push(s.to_string()),
        }
    }
    if formats > 1 {
        return None;
    }
    Some(o)
}

/// One side of a file pair.
#[derive(Clone)]
struct Side {
    id: ObjectId,
    mode: EntryMode,
    path: BString,
}

#[derive(Clone)]
struct Pair {
    old: Option<Side>,
    new: Option<Side>,
    /// Rename score out of [MAX_SCORE].
    score: Option<u32>,
}

fn class(mode: EntryMode) -> u8 {
    match mode.kind() {
        EntryKind::Link => 1,
        EntryKind::Commit => 2,
        EntryKind::Tree => 3,
        _ => 0,
    }
}

impl Pair {
    fn status(&self) -> u8 {
        match (&self.old, &self.new) {
            (None, Some(_)) => b'A',
            (Some(_), None) => b'D',
            (Some(o), Some(n)) => {
                if self.score.is_some() {
                    b'R'
                } else if class(o.mode) != class(n.mode) {
                    b'T'
                } else {
                    b'M'
                }
            }
            (None, None) => b'?',
        }
    }

    fn path(&self) -> &BStr {
        self.new.as_ref().or(self.old.as_ref()).map(|s| s.path.as_bstr()).unwrap_or_default()
    }

    fn sides(&self) -> impl Iterator<Item = &Side> {
        self.old.iter().chain(self.new.iter())
    }
}

/// Settings that change what `git diff` prints and that this layer does not
/// model.
fn config_unmodelled(ctx: &Ctx, o: &Opts) -> bool {
    let config = ctx.repo.config_snapshot();
    let plumbing = config.plumbing();
    let diff_keys = plumbing
        .sections_by_name("diff")
        .is_some_and(|mut sections| sections.any(|s| s.header().subsection_name().is_none() && s.value_names().next().is_some()));
    let coloured = !o.no_color
        && matches!(o.format, Format::Patch)
        && ["color.diff", "color.ui"].iter().any(|k| config.string(*k).is_some_and(|v| v.to_str_lossy().eq_ignore_ascii_case("always")));
    diff_keys || coloured || config.string("core.abbrev").is_some()
}

/// The attributes that convert a file on its way in, which `--no-index`
/// applies inside a repository.
const NO_INDEX_ATTRIBUTES: [&str; 7] = ["diff", "text", "eol", "crlf", "filter", "ident", "working-tree-encoding"];

/// Whether any path in [pairs] has one of [names] set. A `diff` attribute (a
/// driver, `-diff`, `binary`) changes how git prints the path.
fn attributes_set(ctx: &Ctx, pairs: &[Pair], names: &[&str]) -> Result<bool> {
    let index = ctx.repo.index_or_empty()?;
    let mut stack = ctx.repo.attributes_only(&index, Default::default())?;
    let mut outcome = stack.selected_attribute_matches(names.iter().copied());
    for pair in pairs {
        for side in pair.sides() {
            let platform = stack.at_entry(side.path.as_bstr(), Some(gix::index::entry::Mode::FILE))?;
            platform.matching_attributes(&mut outcome);
            let set = outcome.iter_selected().any(|m| !matches!(m.assignment.state, gix::attrs::StateRef::Unspecified));
            if set {
                return Ok(true);
            }
        }
    }
    Ok(false)
}

pub(crate) fn diff(ctx: &Ctx, args: &[String]) -> Result<Option<Out>> {
    let Some(o) = parse(args) else {
        return Ok(None);
    };
    if !ctx.at_top() || config_unmodelled(ctx, &o) {
        return Ok(None);
    }
    if o.no_index {
        return no_index(ctx, &o);
    }
    let Some(specs) = o.paths.iter().map(|p| literal_spec(p)).collect::<Option<Vec<_>>>() else {
        return Ok(None);
    };

    let index = ctx.repo.index_or_empty()?;
    let unmerged = index.entries().iter().any(|e| e.stage_raw() != 0);

    // `--diff-filter=U --name-only`: the unmerged paths.
    if o.filter.as_deref() == Some("U") {
        if o.format != Format::NameOnly || !o.revs.is_empty() || o.cached {
            return Ok(None);
        }
        let mut paths: Vec<&BStr> =
            index.entries().iter().filter(|e| e.stage_raw() != 0).map(|e| e.path(&index)).filter(|p| spec_matches(&specs, p)).collect();
        paths.dedup();
        return Ok(Some(finish(&o, name_lines(ctx, &o, paths.into_iter()), false)));
    }

    // The two trees, held by whichever repository has their objects.
    let empty = ObjectId::empty_tree(ctx.repo.object_hash());
    let tree_of = |spec: &str| -> Result<Option<std::result::Result<ObjectId, RevErr>>> {
        let Some(r) = resolve(ctx, spec)? else {
            return Ok(None);
        };
        Ok(Some(match r {
            Ok(id) => Ok(ctx.repo.find_object(id)?.peel_to_tree()?.id),
            Err(e) => Err(e),
        }))
    };
    macro_rules! tree {
        ($spec:expr, $arg:expr) => {
            match tree_of($spec)? {
                None => return Ok(None),
                Some(Ok(t)) => t,
                Some(Err(_)) => return Ok(Some(bad_revision($arg))),
            }
        };
    }
    let (holder, old_tree, new_tree): (gix::Repository, ObjectId, ObjectId) = match o.revs.as_slice() {
        [] => {
            if unmerged {
                return Ok(None);
            }
            let base = head_tree(&ctx.repo).unwrap_or(empty);
            if o.cached {
                let idx = overlay_tree(&ctx.repo, base, false)?;
                if idx.exotic {
                    return Ok(None);
                }
                (idx.mem, base, idx.tree)
            } else {
                // The working tree laid over the index-as-a-tree, so one
                // in-memory repository holds both trees.
                let idx = overlay_tree(&ctx.repo, base, false)?;
                let wt = overlay_tree(&idx.mem, idx.tree, true)?;
                if idx.exotic || wt.exotic {
                    return Ok(None);
                }
                (wt.mem, idx.tree, wt.tree)
            }
        }
        [one] if !one.contains("..") => {
            let base = tree!(one, one);
            if unmerged {
                return Ok(None);
            }
            let over = overlay_tree(&ctx.repo, base, !o.cached)?;
            if over.exotic {
                return Ok(None);
            }
            (over.mem, base, over.tree)
        }
        [range] if !o.cached => {
            if let Some((a, b)) = range.split_once("...") {
                let a = if a.is_empty() { "HEAD" } else { a };
                let b = if b.is_empty() { "HEAD" } else { b };
                let (Some(Ok(ac)), Some(Ok(bc))) = (resolve(ctx, a)?, resolve(ctx, b)?) else {
                    return Ok(None);
                };
                let ac = ctx.repo.find_object(ac)?.peel_to_commit()?.id;
                let bc = ctx.repo.find_object(bc)?.peel_to_commit()?.id;
                let bases = ctx.repo.merge_bases_many(ac, &[bc])?;
                let [base] = bases.as_slice() else {
                    return Ok(None);
                };
                let old = ctx.repo.find_object(base.detach())?.peel_to_tree()?.id;
                let new = ctx.repo.find_object(bc)?.peel_to_tree()?.id;
                (ctx.repo.clone(), old, new)
            } else if let Some((a, b)) = range.split_once("..") {
                let a = if a.is_empty() { "HEAD" } else { a };
                let b = if b.is_empty() { "HEAD" } else { b };
                (ctx.repo.clone(), tree!(a, range), tree!(b, range))
            } else {
                return Ok(None);
            }
        }
        [a, b] if !o.cached && !a.contains("..") && !b.contains("..") => (ctx.repo.clone(), tree!(a, a), tree!(b, b)),
        _ => return Ok(None),
    };

    let Some(mut pairs) = tree_pairs(&holder, old_tree, new_tree, &specs)? else {
        return Ok(None);
    };
    if attributes_set(ctx, &pairs, &["diff"])? {
        return Ok(None);
    }
    if let Some(min) = o.renames {
        if !detect_renames(&holder, &mut pairs, min)? {
            return Ok(None);
        }
    }
    if let Some(filter) = &o.filter {
        pairs.retain(|p| filter.as_bytes().contains(&p.status()));
    }
    if pairs.iter().any(|p| p.sides().any(|s| s.mode.kind() == EntryKind::Commit)) {
        return Ok(None);
    }
    let changed = !pairs.is_empty();
    let quote = quote_path_config(&ctx.repo);

    let stdout = match o.format {
        Format::Quiet => Vec::new(),
        Format::NameOnly => name_lines(ctx, &o, pairs.iter().map(|p| p.path())),
        Format::NameStatus => {
            // `X<sep>path<end>`, or `R085<sep>old<sep>new<end>`.
            let (sep, end) = if o.z { (0u8, 0u8) } else { (b'\t', b'\n') };
            let mut out = Vec::new();
            let field = |out: &mut Vec<u8>, path: &BStr| {
                out.push(sep);
                if o.z {
                    out.extend_from_slice(path);
                } else {
                    out.extend_from_slice(&c_style(path, quote));
                }
            };
            for p in &pairs {
                if let (Some(score), Some(old)) = (p.score, &p.old) {
                    out.extend_from_slice(format!("R{:03}", score * 100 / MAX_SCORE).as_bytes());
                    field(&mut out, old.path.as_bstr());
                } else {
                    out.push(p.status());
                }
                field(&mut out, p.path());
                out.push(end);
            }
            out
        }
        Format::Numstat | Format::Shortstat => {
            let mut out = Vec::new();
            let (mut files, mut adds, mut dels) = (0u64, 0u64, 0u64);
            for p in &pairs {
                if p.status() == b'T' {
                    return Ok(None);
                }
                let counts = line_counts(&holder, p)?;
                files += 1;
                if o.format == Format::Shortstat {
                    // Binary pairs count as a file but add no lines.
                    if let Some((a, d)) = counts {
                        adds += a as u64;
                        dels += d as u64;
                    }
                    continue;
                }
                match counts {
                    Some((a, d)) => out.extend_from_slice(format!("{a}\t{d}\t").as_bytes()),
                    None => out.extend_from_slice(b"-\t-\t"),
                }
                match (&p.old, p.score) {
                    (Some(old), Some(_)) if o.z => {
                        out.push(0);
                        out.extend_from_slice(&old.path);
                        out.push(0);
                        out.extend_from_slice(p.path());
                        out.push(0);
                    }
                    (Some(old), Some(_)) => {
                        out.extend_from_slice(&pprint_rename(&old.path, p.path(), quote));
                        out.push(b'\n');
                    }
                    _ if o.z => {
                        out.extend_from_slice(p.path());
                        out.push(0);
                    }
                    _ => {
                        out.extend_from_slice(&c_style(p.path(), quote));
                        out.push(b'\n');
                    }
                }
            }
            if o.format == Format::Shortstat {
                out = shortstat_line(files, adds, dels);
            }
            out
        }
        Format::Patch => {
            let mut out = Vec::new();
            for p in &pairs {
                if p.status() == b'T' {
                    return Ok(None);
                }
                if !patch(ctx, &holder, p, o.context, quote, &mut out)? {
                    return Ok(None);
                }
            }
            out
        }
    };
    Ok(Some(finish(&o, stdout, changed)))
}

fn finish(o: &Opts, stdout: Vec<u8>, changed: bool) -> Out {
    let code = if (o.exit_code || o.format == Format::Quiet) && changed { 1 } else { 0 };
    Out { code, stdout, stderr: String::new() }
}

fn bad_revision(arg: &str) -> Out {
    Out::fail(
        128,
        format!(
            "fatal: ambiguous argument '{arg}': unknown revision or path not in the working tree.\n\
             Use '--' to separate paths from revisions, like this:\n\
             'git <command> [<revision>...] -- [<file>...]'\n"
        ),
    )
}

fn name_lines<'a>(ctx: &Ctx, o: &Opts, paths: impl Iterator<Item = &'a BStr>) -> Vec<u8> {
    let quote = quote_path_config(&ctx.repo);
    let mut out = Vec::new();
    for p in paths {
        if o.z {
            out.extend_from_slice(p);
            out.push(0);
        } else {
            out.extend_from_slice(&c_style(p, quote));
            out.push(b'\n');
        }
    }
    out
}

fn shortstat_line(files: u64, adds: u64, dels: u64) -> Vec<u8> {
    if files == 0 {
        return Vec::new();
    }
    let mut s = if files == 1 { " 1 file changed".to_string() } else { format!(" {files} files changed") };
    if adds > 0 || dels == 0 {
        s.push_str(&if adds == 1 { ", 1 insertion(+)".to_string() } else { format!(", {adds} insertions(+)") });
    }
    if dels > 0 || adds == 0 {
        s.push_str(&if dels == 1 { ", 1 deletion(-)".to_string() } else { format!(", {dels} deletions(-)") });
    }
    s.push('\n');
    s.into_bytes()
}

/// Every blob-level change between two trees, without rename detection, in
/// git's path order. None when a pathspec cannot be matched here.
fn tree_pairs(repo: &gix::Repository, old: ObjectId, new: ObjectId, specs: &[BString]) -> Result<Option<Vec<Pair>>> {
    if old == new {
        return Ok(Some(Vec::new()));
    }
    let old_t = repo.find_tree(old)?;
    let new_t = repo.find_tree(new)?;
    let changes = repo.diff_tree_to_tree(&old_t, &new_t, gix::diff::Options::default().with_rewrites(None))?;
    use gix::object::tree::diff::ChangeDetached;
    let mut pairs = Vec::new();
    for change in changes {
        let pair = match change {
            ChangeDetached::Addition { location, entry_mode, id, .. } => {
                Pair { old: None, new: Some(Side { id, mode: entry_mode, path: location }), score: None }
            }
            ChangeDetached::Deletion { location, entry_mode, id, .. } => {
                Pair { old: Some(Side { id, mode: entry_mode, path: location }), new: None, score: None }
            }
            ChangeDetached::Modification { location, previous_entry_mode, previous_id, entry_mode, id } => {
                // A tree turned into a blob (or back): the blob half only.
                let o_tree = previous_entry_mode.is_tree();
                let n_tree = entry_mode.is_tree();
                Pair {
                    old: (!o_tree).then(|| Side { id: previous_id, mode: previous_entry_mode, path: location.clone() }),
                    new: (!n_tree).then(|| Side { id, mode: entry_mode, path: location }),
                    score: None,
                }
            }
            ChangeDetached::Rewrite { .. } => return Ok(None),
        };
        if pair.sides().all(|s| s.mode.is_tree()) || (pair.old.is_none() && pair.new.is_none()) {
            continue;
        }
        if !spec_matches(specs, pair.path()) {
            continue;
        }
        pairs.push(pair);
    }
    pairs.sort_by(|a, b| a.path().cmp(b.path()));
    Ok(Some(pairs))
}

// ------------------------------------------------------------- renames --

/// git's `buffer_is_binary`: a NUL in the first 8000 bytes.
fn is_binary(data: &[u8]) -> bool {
    data[..data.len().min(8000)].contains(&0)
}

/// diffcore-delta's span hashes: the content cut after each newline or at
/// 64 bytes, each chunk hashed, and the bytes per hash counted.
fn span_counts(data: &[u8]) -> std::collections::HashMap<u32, u64> {
    const HASHBASE: u32 = 107927;
    let text = !is_binary(data);
    let mut counts = std::collections::HashMap::new();
    let (mut accum1, mut accum2) = (0u32, 0u32);
    let mut n = 0u64;
    let mut i = 0;
    while i < data.len() {
        let c = data[i] as u32;
        i += 1;
        if text && c == b'\r' as u32 && i < data.len() && data[i] == b'\n' {
            continue;
        }
        let old_1 = accum1;
        accum1 = (accum1 << 7) ^ (accum2 >> 25);
        accum2 = (accum2 << 7) ^ (old_1 >> 25);
        accum1 = accum1.wrapping_add(c);
        n += 1;
        if n < 64 && c != b'\n' as u32 {
            continue;
        }
        let h = accum1.wrapping_add(accum2.wrapping_mul(0x61)) % HASHBASE;
        *counts.entry(h).or_insert(0) += n;
        n = 0;
        accum1 = 0;
        accum2 = 0;
    }
    if n > 0 {
        let h = accum1.wrapping_add(accum2.wrapping_mul(0x61)) % HASHBASE;
        *counts.entry(h).or_insert(0) += n;
    }
    counts
}

struct Candidate {
    side: Side,
    data: Vec<u8>,
    spans: Option<std::collections::HashMap<u32, u64>>,
}

impl Candidate {
    fn spans(&mut self) -> &std::collections::HashMap<u32, u64> {
        if self.spans.is_none() {
            self.spans = Some(span_counts(&self.data));
        }
        self.spans.as_ref().expect("just set")
    }
}

/// diffcore-rename's `estimate_similarity`.
fn similarity(src: &mut Candidate, dst: &mut Candidate, minimum: u32) -> u32 {
    let is_reg = |m: EntryMode| matches!(m.kind(), EntryKind::Blob | EntryKind::BlobExecutable);
    if !is_reg(src.side.mode) || !is_reg(dst.side.mode) {
        return 0;
    }
    let (s, d) = (src.data.len() as u64, dst.data.len() as u64);
    let max = s.max(d);
    let base = s.min(d);
    let delta = max - base;
    if max * ((MAX_SCORE - minimum) as u64) < delta * (MAX_SCORE as u64) {
        return 0;
    }
    if d == 0 {
        return 0;
    }
    let src_spans = src.spans().clone();
    let dst_spans = dst.spans();
    let copied: u64 = src_spans.iter().map(|(h, n)| (*n).min(*dst_spans.get(h).unwrap_or(&0))).sum();
    (copied * MAX_SCORE as u64 / max) as u32
}

fn basename(p: &BStr) -> &[u8] {
    match p.rfind_byte(b'/') {
        Some(i) => &p[i + 1..],
        None => p,
    }
}

/// diffcore-rename for `-M`: exact renames, then unique basenames, then the
/// best-scoring pairs. Pairs a deletion with an addition in [pairs]. False
/// when there are more candidates than `diff.renameLimit`, where git warns
/// and gives up.
fn detect_renames(repo: &gix::Repository, pairs: &mut Vec<Pair>, minimum: u32) -> Result<bool> {
    let empty_blob = ObjectId::empty_blob(repo.object_hash());
    let usable = |s: &Side| !matches!(s.mode.kind(), EntryKind::Commit | EntryKind::Tree) && s.id != empty_blob;
    let srcs_at: Vec<usize> = (0..pairs.len()).filter(|&i| pairs[i].new.is_none() && pairs[i].old.as_ref().is_some_and(usable)).collect();
    let dsts_at: Vec<usize> = (0..pairs.len()).filter(|&i| pairs[i].old.is_none() && pairs[i].new.as_ref().is_some_and(usable)).collect();
    if srcs_at.is_empty() || dsts_at.is_empty() {
        return Ok(true);
    }

    // dst pair index -> (src pair index, score)
    let mut found: std::collections::BTreeMap<usize, (usize, u32)> = Default::default();
    let mut used = vec![false; srcs_at.len()];

    // Exact: the same blob, preferring a source with the same basename.
    for &d in &dsts_at {
        let dst = pairs[d].new.as_ref().expect("addition");
        let mut best: Option<(usize, bool)> = None;
        for (j, &s) in srcs_at.iter().enumerate() {
            let src = pairs[s].old.as_ref().expect("deletion");
            if used[j] || src.id != dst.id || class(src.mode) != class(dst.mode) {
                continue;
            }
            let same = basename(src.path.as_bstr()) == basename(dst.path.as_bstr());
            if best.is_none_or(|(_, b)| same && !b) {
                best = Some((j, same));
            }
        }
        if let Some((j, _)) = best {
            used[j] = true;
            found.insert(d, (srcs_at[j], MAX_SCORE));
        }
    }

    let load =
        |side: &Side| -> Result<Candidate> { Ok(Candidate { side: side.clone(), data: repo.find_object(side.id)?.detach().data, spans: None }) };
    let mut src_c: Vec<Option<Candidate>> = srcs_at
        .iter()
        .enumerate()
        .map(|(j, &s)| if used[j] { Ok(None) } else { load(pairs[s].old.as_ref().expect("deletion")).map(Some) })
        .collect::<Result<_>>()?;
    let remaining_dsts: Vec<usize> = dsts_at.iter().copied().filter(|d| !found.contains_key(d)).collect();
    let mut dst_c: Vec<Candidate> = remaining_dsts.iter().map(|&d| load(pairs[d].new.as_ref().expect("addition"))).collect::<Result<_>>()?;

    // Unique basenames on both sides, at a higher bar.
    let min_basename = minimum + (MAX_SCORE - minimum) / 2;
    {
        let mut src_names: std::collections::HashMap<Vec<u8>, Option<usize>> = Default::default();
        for (j, c) in src_c.iter().enumerate() {
            if let Some(c) = c {
                let e = src_names.entry(basename(c.side.path.as_bstr()).to_vec()).or_insert(Some(j));
                if *e != Some(j) {
                    *e = None;
                }
            }
        }
        let mut dst_names: std::collections::HashMap<Vec<u8>, Option<usize>> = Default::default();
        for (i, c) in dst_c.iter().enumerate() {
            let e = dst_names.entry(basename(c.side.path.as_bstr()).to_vec()).or_insert(Some(i));
            if *e != Some(i) {
                *e = None;
            }
        }
        for i in 0..dst_c.len() {
            let name = basename(dst_c[i].side.path.as_bstr()).to_vec();
            let (Some(Some(j)), Some(Some(di))) = (src_names.get(&name), dst_names.get(&name)) else {
                continue;
            };
            if *di != i {
                continue;
            }
            let j = *j;
            let Some(src) = src_c[j].as_mut() else { continue };
            let score = similarity(src, &mut dst_c[i], minimum);
            if score < min_basename {
                continue;
            }
            found.insert(remaining_dsts[i], (srcs_at[j], score));
            src_c[j] = None;
        }
    }

    // The matrix: each remaining destination's four best sources, then the
    // best pairs first, each source used once.
    let open_dsts: Vec<usize> = (0..dst_c.len()).filter(|&i| !found.contains_key(&remaining_dsts[i])).collect();
    let open_srcs: Vec<usize> = (0..src_c.len()).filter(|&j| src_c[j].is_some()).collect();
    if open_dsts.is_empty() || open_srcs.is_empty() {
        apply_renames(pairs, found);
        return Ok(true);
    }
    const LIMIT: usize = 1000;
    if open_dsts.len() * open_srcs.len() > LIMIT * LIMIT {
        return Ok(false);
    }
    #[derive(Clone, Copy)]
    struct Score {
        dst: isize,
        src: usize,
        score: i64,
        name: i64,
    }
    let cmp = |a: &Score, b: &Score| -> std::cmp::Ordering {
        // git's score_compare: higher score first, then same basename.
        if a.score == b.score {
            b.name.cmp(&a.name)
        } else {
            b.score.cmp(&a.score)
        }
    };
    const PER_DST: usize = 4;
    let mut mx: Vec<Score> = Vec::with_capacity(open_dsts.len() * PER_DST);
    for &i in &open_dsts {
        let mut m = [Score { dst: -1, src: 0, score: 0, name: 0 }; PER_DST];
        for &j in &open_srcs {
            let src = src_c[j].as_mut().expect("open");
            let score = similarity(src, &mut dst_c[i], minimum) as i64;
            let name = (basename(src.side.path.as_bstr()) == basename(dst_c[i].side.path.as_bstr())) as i64;
            let this = Score { dst: i as isize, src: j, score, name };
            let mut worst = 0;
            for k in 1..PER_DST {
                if cmp(&m[k], &m[worst]) == std::cmp::Ordering::Greater {
                    worst = k;
                }
            }
            if cmp(&m[worst], &this) == std::cmp::Ordering::Greater {
                m[worst] = this;
            }
        }
        mx.extend_from_slice(&m);
    }
    mx.sort_by(cmp);
    let mut src_used = vec![false; src_c.len()];
    for s in mx {
        if s.dst < 0 || s.score < minimum as i64 {
            break;
        }
        let d = remaining_dsts[s.dst as usize];
        if found.contains_key(&d) || src_used[s.src] {
            continue;
        }
        src_used[s.src] = true;
        found.insert(d, (srcs_at[s.src], s.score as u32));
    }
    apply_renames(pairs, found);
    Ok(true)
}

fn apply_renames(pairs: &mut Vec<Pair>, found: std::collections::BTreeMap<usize, (usize, u32)>) {
    let mut drop = vec![false; pairs.len()];
    for (d, (s, score)) in &found {
        pairs[*d].old = pairs[*s].old.clone();
        pairs[*d].score = Some(*score);
        drop[*s] = true;
    }
    let mut i = 0;
    pairs.retain(|_| {
        let keep = !drop[i];
        i += 1;
        keep
    });
}

// ------------------------------------------------------------ contents --

fn blob(repo: &gix::Repository, side: Option<&Side>) -> Result<Vec<u8>> {
    match side {
        Some(s) => Ok(repo.find_object(s.id)?.detach().data),
        None => Ok(Vec::new()),
    }
}

/// Added and deleted lines, or None for a binary pair.
fn line_counts(repo: &gix::Repository, p: &Pair) -> Result<Option<(u32, u32)>> {
    let old = blob(repo, p.old.as_ref())?;
    let new = blob(repo, p.new.as_ref())?;
    if is_binary(&old) || is_binary(&new) {
        return Ok(None);
    }
    let input = InternedInput::new(old.as_slice(), new.as_slice());
    let diff = Diff::compute(Algorithm::Myers, &input);
    Ok(Some((diff.count_additions(), diff.count_removals())))
}

/// `pprint_rename`: `a => b`, or the common prefix and suffix around
/// `{a => b}`.
fn pprint_rename(a: &[u8], b: &[u8], quote: bool) -> Vec<u8> {
    let qa = c_style(a, quote);
    let qb = c_style(b, quote);
    if qa.as_slice() != a || qb.as_slice() != b {
        let mut out = qa;
        out.extend_from_slice(b" => ");
        out.extend_from_slice(&qb);
        return out;
    }
    let (la, lb) = (a.len() as isize, b.len() as isize);
    let at = |s: &[u8], i: isize| -> u8 {
        if i < 0 || i as usize >= s.len() {
            0
        } else {
            s[i as usize]
        }
    };
    let mut pfx = 0isize;
    let mut i = 0isize;
    while i < la && i < lb && a[i as usize] == b[i as usize] {
        if a[i as usize] == b'/' {
            pfx = i + 1;
        }
        i += 1;
    }
    let adj = if pfx > 0 { 1 } else { 0 };
    let (mut oa, mut ob) = (la, lb);
    let mut sfx = 0isize;
    while pfx - adj <= oa && pfx - adj <= ob && at(a, oa) == at(b, ob) {
        if at(a, oa) == b'/' {
            sfx = la - oa;
        }
        oa -= 1;
        ob -= 1;
    }
    let a_mid = (la - pfx - sfx).max(0);
    let b_mid = (lb - pfx - sfx).max(0);
    let mut out = Vec::new();
    let braces = pfx + sfx > 0;
    if braces {
        out.extend_from_slice(&a[..pfx as usize]);
        out.push(b'{');
    }
    out.extend_from_slice(&a[pfx as usize..(pfx + a_mid) as usize]);
    out.extend_from_slice(b" => ");
    out.extend_from_slice(&b[pfx as usize..(pfx + b_mid) as usize]);
    if braces {
        out.push(b'}');
        out.extend_from_slice(&a[(la - sfx) as usize..]);
    }
    out
}

/// [id] in an `index` line: abbreviated as git does, the null id as zeros.
fn abbrev(ctx: &Ctx, id: Option<ObjectId>) -> Result<String> {
    let len = {
        let packed = ctx.repo.objects.packed_object_count()?;
        let bits = 64 - packed.leading_zeros();
        (bits.div_ceil(2) as usize).max(7)
    };
    let Some(id) = id else {
        return Ok("0".repeat(len));
    };
    if ctx.repo.has_object(id) {
        if let Ok(short) = super::revs::short_hex(ctx, id, None) {
            return Ok(short);
        }
    }
    Ok(id.to_hex_with_len(len).to_string())
}

fn mode_str(m: EntryMode) -> String {
    format!("{:06o}", m.value())
}

/// `quote_two(prefix, path)`: the prefix and path quoted as one.
fn prefixed(prefix: &[u8], path: &[u8], quote: bool) -> Vec<u8> {
    let mut joined = prefix.to_vec();
    joined.extend_from_slice(path);
    c_style(&joined, quote)
}

/// The default funcname rule: a line starting with a letter, `_` or `$`,
/// cut to 80 bytes and trailing whitespace.
fn funcname(line: &[u8]) -> Option<&[u8]> {
    let first = *line.first()?;
    if !(first.is_ascii_alphabetic() || first == b'_' || first == b'$') {
        return None;
    }
    let mut end = line.len().min(80);
    while end > 0 && matches!(line[end - 1], b' ' | b'\t' | b'\n' | b'\r' | 0x0b | 0x0c) {
        end -= 1;
    }
    Some(&line[..end])
}

fn split_lines(data: &[u8]) -> Vec<&[u8]> {
    let mut lines = Vec::new();
    let mut start = 0;
    for (i, &b) in data.iter().enumerate() {
        if b == b'\n' {
            lines.push(&data[start..=i]);
            start = i + 1;
        }
    }
    if start < data.len() {
        lines.push(&data[start..]);
    }
    lines
}

fn emit_line(out: &mut Vec<u8>, sign: u8, line: &[u8]) {
    out.push(sign);
    out.extend_from_slice(line);
    if line.last() != Some(&b'\n') {
        out.extend_from_slice(b"\n\\ No newline at end of file\n");
    }
}

/// One file's patch, appended to [out]. False when it is something this layer
/// leaves to git.
fn patch(ctx: &Ctx, repo: &gix::Repository, p: &Pair, context: usize, quote: bool, out: &mut Vec<u8>) -> Result<bool> {
    let old_path = p.old.as_ref().map(|s| s.path.clone()).unwrap_or_else(|| p.path().to_owned());
    let new_path = p.path().to_owned();
    let mut header = Vec::new();
    header.extend_from_slice(b"diff --git ");
    header.extend_from_slice(&prefixed(b"a/", &old_path, quote));
    header.push(b' ');
    header.extend_from_slice(&prefixed(b"b/", &new_path, quote));
    header.push(b'\n');
    match (&p.old, &p.new) {
        (None, Some(n)) => header.extend_from_slice(format!("new file mode {}\n", mode_str(n.mode)).as_bytes()),
        (Some(o), None) => header.extend_from_slice(format!("deleted file mode {}\n", mode_str(o.mode)).as_bytes()),
        (Some(o), Some(n)) if o.mode != n.mode => {
            header.extend_from_slice(format!("old mode {}\nnew mode {}\n", mode_str(o.mode), mode_str(n.mode)).as_bytes());
        }
        _ => {}
    }
    if let Some(score) = p.score {
        header.extend_from_slice(format!("similarity index {}%\nrename from ", score * 100 / MAX_SCORE).as_bytes());
        header.extend_from_slice(&c_style(&old_path, quote));
        header.extend_from_slice(b"\nrename to ");
        header.extend_from_slice(&c_style(&new_path, quote));
        header.push(b'\n');
    }
    let old_id = p.old.as_ref().map(|s| s.id);
    let new_id = p.new.as_ref().map(|s| s.id);
    if old_id != new_id {
        header.extend_from_slice(format!("index {}..{}", abbrev(ctx, old_id)?, abbrev(ctx, new_id)?).as_bytes());
        if let (Some(o), Some(n)) = (&p.old, &p.new) {
            if o.mode == n.mode {
                header.extend_from_slice(format!(" {}", mode_str(o.mode)).as_bytes());
            }
        }
        header.push(b'\n');
    }

    let old_label = if p.old.is_some() { prefixed(b"a/", &old_path, quote) } else { b"/dev/null".to_vec() };
    let new_label = if p.new.is_some() { prefixed(b"b/", &new_path, quote) } else { b"/dev/null".to_vec() };
    let old = blob(repo, p.old.as_ref())?;
    let new = blob(repo, p.new.as_ref())?;
    if is_binary(&old) || is_binary(&new) {
        out.extend_from_slice(&header);
        if old_id != new_id {
            out.extend_from_slice(b"Binary files ");
            out.extend_from_slice(&old_label);
            out.extend_from_slice(b" and ");
            out.extend_from_slice(&new_label);
            out.extend_from_slice(b" differ\n");
        }
        return Ok(true);
    }

    let input = InternedInput::new(old.as_slice(), new.as_slice());
    let mut diff = Diff::compute(Algorithm::Myers, &input);
    diff.postprocess_lines(&input);
    let hunks: Vec<_> = diff.hunks().collect();
    out.extend_from_slice(&header);
    if hunks.is_empty() {
        return Ok(true);
    }
    let tab = |label: &[u8]| if label.contains(&b' ') { &b"\t"[..] } else { &b""[..] };
    out.extend_from_slice(b"--- ");
    out.extend_from_slice(&old_label);
    out.extend_from_slice(tab(&old_label));
    out.extend_from_slice(b"\n+++ ");
    out.extend_from_slice(&new_label);
    out.extend_from_slice(tab(&new_label));
    out.push(b'\n');

    let a = split_lines(&old);
    let b = split_lines(&new);
    // Group changes whose gap is at most twice the context.
    let mut groups: Vec<Vec<gix::diff::blob::Hunk>> = Vec::new();
    for h in hunks {
        if let Some(last) = groups.last_mut() {
            let prev = last.last().expect("non-empty");
            if (h.before.start - prev.before.end) as usize <= 2 * context {
                last.push(h);
                continue;
            }
        }
        groups.push(vec![h]);
    }
    let mut func: Vec<u8> = Vec::new();
    let mut search_limit: isize = -1;
    for g in groups {
        let first = &g[0];
        let last = g.last().expect("non-empty");
        let s1 = (first.before.start as usize).saturating_sub(context);
        let s2 = (first.after.start as usize).saturating_sub(context);
        let e1 = (last.before.end as usize + context).min(a.len());
        let e2 = (last.after.end as usize + context).min(b.len());

        let mut l = s1 as isize - 1;
        while l > search_limit && l >= 0 {
            if let Some(f) = funcname(a[l as usize]) {
                func = f.to_vec();
                break;
            }
            l -= 1;
        }
        search_limit = s1 as isize - 1;

        let range = |start: usize, count: usize| {
            let shown = if count == 0 { start } else { start + 1 };
            if count == 1 {
                format!("{shown}")
            } else {
                format!("{shown},{count}")
            }
        };
        out.extend_from_slice(format!("@@ -{} +{} @@", range(s1, e1 - s1), range(s2, e2 - s2)).as_bytes());
        if !func.is_empty() {
            out.push(b' ');
            out.extend_from_slice(&func);
        }
        out.push(b'\n');

        let mut i = s1;
        for h in &g {
            while i < h.before.start as usize {
                emit_line(out, b' ', a[i]);
                i += 1;
            }
            for line in &a[h.before.start as usize..h.before.end as usize] {
                emit_line(out, b'-', line);
            }
            for line in &b[h.after.start as usize..h.after.end as usize] {
                emit_line(out, b'+', line);
            }
            i = h.before.end as usize;
        }
        while i < e1 {
            emit_line(out, b' ', a[i]);
            i += 1;
        }
    }
    Ok(true)
}

/// `git diff --numstat --no-index -- /dev/null <file>`: an untracked file's
/// line count. git exits 1 because the sides differ.
fn no_index(ctx: &Ctx, o: &Opts) -> Result<Option<Out>> {
    let [null, path] = o.paths.as_slice() else {
        return Ok(None);
    };
    if null != "/dev/null" || !o.revs.is_empty() || o.format != Format::Numstat || o.z {
        return Ok(None);
    }
    let Some(rel) = literal_spec(path) else {
        return Ok(None);
    };
    if rel.is_empty() {
        return Ok(None);
    }
    // `core.autocrlf` and the conversion attributes would convert the file
    // before git hashes and counts it.
    let config = ctx.repo.config_snapshot();
    let autocrlf = config.string("core.autocrlf").is_some_and(|v| !v.to_str_lossy().eq_ignore_ascii_case("false"));
    if autocrlf || config.string("core.eol").is_some() {
        return Ok(None);
    }
    drop(config);
    let disk = ctx.top.join(gix::path::from_bstr(rel.as_bstr())?);
    let meta = std::fs::symlink_metadata(&disk)?;
    if !meta.is_file() {
        return Ok(None);
    }
    let pair =
        Pair { old: None, new: Some(Side { id: ObjectId::null(ctx.repo.object_hash()), mode: EntryKind::Blob.into(), path: rel }), score: None };
    if attributes_set(ctx, std::slice::from_ref(&pair), &NO_INDEX_ATTRIBUTES)? {
        return Ok(None);
    }
    let data = std::fs::read(&disk)?;
    let mut out = if is_binary(&data) { b"-\t-\t".to_vec() } else { format!("{}\t0\t", split_lines(&data).len()).into_bytes() };
    out.extend_from_slice(&pprint_rename(b"/dev/null", path.as_bytes(), quote_path_config(&ctx.repo)));
    out.push(b'\n');
    Ok(Some(Out { code: 1, stdout: out, stderr: String::new() }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rename_display_matches_git() {
        assert_eq!(pprint_rename(b"a.txt", b"b.txt", true), b"a.txt => b.txt");
        assert_eq!(pprint_rename(b"src/a.txt", b"src/b.txt", true), b"src/{a.txt => b.txt}");
        assert_eq!(pprint_rename(b"old/x/f.rs", b"new/x/f.rs", true), b"{old => new}/x/f.rs");
        assert_eq!(pprint_rename(b"a/f", b"a/b/f", true), b"a/{ => b}/f");
    }

    #[test]
    fn rename_scores_read_like_git() {
        assert_eq!(rename_score(""), Some(30000));
        assert_eq!(rename_score("50%"), Some(30000));
        assert_eq!(rename_score("5"), Some(30000));
        assert_eq!(rename_score("90"), Some(54000));
    }
}
