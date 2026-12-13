//! `git log` with a `--format` / `--pretty=format:` of the common
//! placeholders, in git's default date order or `--topo-order`, and
//! `git show -s --format=`. The walk follows git's own rules (newest commit
//! first, first-queued first on a tie; graph order a stack over the tips)
//! rather than gix's, so same-second commits come out in git's order.

use anyhow::Result;
use gix::bstr::ByteSlice;
use gix::ObjectId;
use std::collections::{BinaryHeap, HashMap, HashSet};

use super::revs::{resolve, short_hex};
use super::{Ctx, Out};

/// One commit, parsed once.
pub(super) struct Commit {
    pub(super) data: Vec<u8>,
    hash: gix::hash::Kind,
    pub(super) parents: Vec<ObjectId>,
    pub(super) date: i64,
}

impl Commit {
    pub(super) fn load(repo: &gix::Repository, id: ObjectId) -> Result<Option<Commit>> {
        let object = repo.find_object(id)?;
        if object.kind != gix::object::Kind::Commit {
            return Ok(None);
        }
        let data = object.detach().data;
        let hash = repo.object_hash();
        let (parents, date) = {
            let c = gix::objs::CommitRef::from_bytes(&data, hash)?;
            (c.parents().collect(), c.committer()?.time()?.seconds)
        };
        Ok(Some(Commit { data, hash, parents, date }))
    }

    pub(super) fn parsed(&self) -> Result<gix::objs::CommitRef<'_>> {
        Ok(gix::objs::CommitRef::from_bytes(&self.data, self.hash)?)
    }
}

/// git's `format_subject`: the first paragraph's lines, trailing whitespace
/// trimmed, joined by spaces; and the offset where the body starts.
pub(super) fn subject_and_body(message: &[u8]) -> (Vec<u8>, &[u8]) {
    let mut rest = skip_blank_lines(message);
    let mut subject = Vec::new();
    while !rest.is_empty() {
        let len = rest.find_byte(b'\n').map_or(rest.len(), |i| i + 1);
        let line = &rest[..len];
        rest = &rest[len..];
        let trimmed = line.trim_end_with(|c| c.is_ascii_whitespace());
        if trimmed.is_empty() {
            break;
        }
        if !subject.is_empty() {
            subject.push(b' ');
        }
        subject.extend_from_slice(trimmed);
    }
    (subject, skip_blank_lines(rest))
}

fn skip_blank_lines(mut s: &[u8]) -> &[u8] {
    loop {
        let len = s.find_byte(b'\n').map_or(s.len(), |i| i + 1);
        if len == 0 || !s[..len].iter().all(|c| c.is_ascii_whitespace()) {
            return s;
        }
        s = &s[len..];
    }
}

// ------------------------------------------------------------------ dates --

/// Days since the epoch to (year, month, day).
fn civil(days: i64) -> (i64, u32, u32) {
    let z = days + 719468;
    let era = z.div_euclid(146097);
    let doe = z.rem_euclid(146097);
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let m = if mp < 10 { mp + 3 } else { mp - 9 } as u32;
    (yoe + era * 400 + i64::from(m <= 2), m, d)
}

/// `%aI` (`strict`) or `%ai`: the time in its own offset.
fn iso(t: gix::date::Time, strict: bool) -> String {
    let local = t.seconds + t.offset as i64;
    let (y, mo, d) = civil(local.div_euclid(86400));
    let secs = local.rem_euclid(86400);
    let (h, mi, s) = (secs / 3600, secs / 60 % 60, secs % 60);
    let sign = if t.offset < 0 { '-' } else { '+' };
    let off = t.offset.unsigned_abs();
    let (oh, om) = (off / 3600, off / 60 % 60);
    if strict && t.offset == 0 {
        format!("{y:04}-{mo:02}-{d:02}T{h:02}:{mi:02}:{s:02}Z")
    } else if strict {
        format!("{y:04}-{mo:02}-{d:02}T{h:02}:{mi:02}:{s:02}{sign}{oh:02}:{om:02}")
    } else {
        format!("{y:04}-{mo:02}-{d:02} {h:02}:{mi:02}:{s:02} {sign}{oh:02}{om:02}")
    }
}

/// git's `show_date_relative`, in English.
fn relative(time: i64, now: i64) -> String {
    let plural = |n: i64, unit: &str| {
        if n == 1 {
            format!("{n} {unit} ago")
        } else {
            format!("{n} {unit}s ago")
        }
    };
    if now < time {
        return "in the future".into();
    }
    let mut diff = now - time;
    if diff < 90 {
        return plural(diff, "second");
    }
    diff = (diff + 30) / 60;
    if diff < 90 {
        return plural(diff, "minute");
    }
    diff = (diff + 30) / 60;
    if diff < 36 {
        return plural(diff, "hour");
    }
    diff = (diff + 12) / 24;
    if diff < 14 {
        return plural(diff, "day");
    }
    if diff < 70 {
        return plural((diff + 3) / 7, "week");
    }
    if diff < 365 {
        return plural((diff + 15) / 30, "month");
    }
    if diff < 1825 {
        let total = (diff * 12 * 2 + 365) / (365 * 2);
        let (years, months) = (total / 12, total % 12);
        if months == 0 {
            return plural(years, "year");
        }
        let y = if years == 1 { "1 year".to_string() } else { format!("{years} years") };
        return if months == 1 { format!("{y}, 1 month ago") } else { format!("{y}, {months} months ago") };
    }
    plural((diff + 183) / 365, "year")
}

/// Whether git would print its messages in English: relative dates are
/// translated otherwise.
fn english_messages() -> bool {
    for var in ["LC_ALL", "LC_MESSAGES", "LANG"] {
        if let Ok(v) = std::env::var(var) {
            if v.is_empty() {
                continue;
            }
            return v == "C" || v == "POSIX" || v.starts_with("C.") || v.starts_with("en");
        }
    }
    true
}

// ------------------------------------------------------------ decorations --

#[derive(Clone, Copy, PartialEq, Eq)]
enum Deco {
    Head,
    Local,
    Remote,
    Tag,
    Other,
}

struct Decoration {
    name: String,
    kind: Deco,
}

struct Decorations {
    by_commit: HashMap<ObjectId, Vec<Decoration>>,
    /// The branch HEAD points at, in full.
    head_branch: Option<String>,
    full: bool,
}

/// git's default decoration set: branches, remotes, tags, the stash and HEAD.
fn decoration_kind(name: &str) -> Option<Deco> {
    if name.starts_with("refs/heads/") {
        Some(Deco::Local)
    } else if name.starts_with("refs/remotes/") {
        Some(Deco::Remote)
    } else if name.starts_with("refs/tags/") {
        Some(Deco::Tag)
    } else if name == "refs/stash" {
        Some(Deco::Other)
    } else {
        None
    }
}

/// A ref's direct target, following symbolic refs but not tags.
pub(super) fn ref_target(repo: &gix::Repository, r: &gix::Reference<'_>) -> Result<Option<ObjectId>> {
    let mut target = r.target().into_owned();
    for _ in 0..5 {
        match target {
            gix::refs::Target::Object(id) => return Ok(Some(id)),
            gix::refs::Target::Symbolic(name) => match repo.try_find_reference(name.as_ref())? {
                Some(next) => target = next.target().into_owned(),
                None => return Ok(None),
            },
        }
    }
    Ok(None)
}

fn load_decorations(ctx: &Ctx, full: bool) -> Result<Decorations> {
    let mut refs: Vec<(String, ObjectId)> = Vec::new();
    for r in ctx.repo.references()?.all()? {
        let r = r.map_err(|e| anyhow::anyhow!("{e}"))?;
        let name = r.name().as_bstr().to_str_lossy().into_owned();
        if decoration_kind(&name).is_none() {
            continue;
        }
        if let Some(id) = ref_target(&ctx.repo, &r)? {
            refs.push((name, id));
        }
    }
    refs.sort();
    // git prepends each decoration as it walks refs in order, then HEAD.
    let mut by_commit: HashMap<ObjectId, Vec<Decoration>> = HashMap::new();
    let mut add = |id: ObjectId, name: &str, kind: Deco| {
        by_commit.entry(id).or_default().insert(0, Decoration { name: name.to_string(), kind });
    };
    for (name, id) in &refs {
        let kind = decoration_kind(name).expect("filtered");
        add(*id, name, kind);
        let mut object = ctx.repo.find_object(*id)?;
        while object.kind == gix::object::Kind::Tag {
            let target = object.to_tag_ref_iter().target_id()?;
            add(target, name, Deco::Tag);
            object = ctx.repo.find_object(target)?;
        }
    }
    let head = ctx.repo.head()?;
    let head_branch = head.referent_name().map(|n| n.as_bstr().to_str_lossy().into_owned());
    if let Some(id) = head.id() {
        add(id.detach(), "HEAD", Deco::Head);
    }
    Ok(Decorations { by_commit, head_branch, full })
}

impl Decorations {
    fn show(&self, name: &str) -> String {
        if self.full {
            return name.to_string();
        }
        ["refs/heads/", "refs/tags/", "refs/remotes/"].iter().find_map(|p| name.strip_prefix(p)).unwrap_or(name).to_string()
    }

    /// git's `format_decorations` with an empty prefix and suffix.
    fn format(&self, id: &ObjectId) -> String {
        let Some(list) = self.by_commit.get(id) else {
            return String::new();
        };
        let current = if list.iter().any(|d| d.kind == Deco::Head) {
            self.head_branch.as_ref().and_then(|b| list.iter().position(|d| d.kind == Deco::Local && &d.name == b))
        } else {
            None
        };
        let mut out = String::new();
        for (i, d) in list.iter().enumerate() {
            if Some(i) == current {
                continue;
            }
            if !out.is_empty() {
                out.push_str(", ");
            }
            if d.kind == Deco::Tag {
                out.push_str("tag: ");
            }
            out.push_str(&self.show(&d.name));
            if d.kind == Deco::Head {
                if let Some(c) = current {
                    out.push_str(" -> ");
                    out.push_str(&self.show(&list[c].name));
                }
            }
        }
        out
    }
}

// ---------------------------------------------------------------- formats --

/// A parsed `--format`: literal bytes and placeholders.
enum Piece {
    Lit(Vec<u8>),
    Ph(&'static str),
}

const PLACEHOLDERS: &[&str] =
    &["H", "h", "T", "t", "P", "p", "an", "ae", "at", "aI", "ai", "ar", "cn", "ce", "ct", "cI", "ci", "cr", "s", "b", "B", "D", "d"];

fn parse_format(f: &str) -> Option<Vec<Piece>> {
    let b = f.as_bytes();
    let mut out = Vec::new();
    let mut lit = Vec::new();
    let mut i = 0;
    while i < b.len() {
        if b[i] != b'%' {
            lit.push(b[i]);
            i += 1;
            continue;
        }
        let rest = &f[i + 1..];
        if rest.starts_with('%') {
            lit.push(b'%');
            i += 2;
        } else if rest.starts_with('n') {
            lit.push(b'\n');
            i += 2;
        } else if let Some(hex) = rest.strip_prefix('x') {
            let byte = u8::from_str_radix(hex.get(..2)?, 16).ok()?;
            lit.push(byte);
            i += 4;
        } else {
            // Longest match first: `%an` before a bare letter.
            let ph = PLACEHOLDERS.iter().filter(|p| rest.starts_with(**p)).max_by_key(|p| p.len())?;
            if !lit.is_empty() {
                out.push(Piece::Lit(std::mem::take(&mut lit)));
            }
            out.push(Piece::Ph(ph));
            i += 1 + ph.len();
        }
    }
    if !lit.is_empty() {
        out.push(Piece::Lit(lit));
    }
    Some(out)
}

fn uses(pieces: &[Piece], names: &[&str]) -> bool {
    pieces.iter().any(|p| matches!(p, Piece::Ph(n) if names.contains(n)))
}

struct Formatter<'a> {
    ctx: &'a Ctx,
    pieces: Vec<Piece>,
    decorations: Option<Decorations>,
    now: i64,
}

impl Formatter<'_> {
    fn expand(&self, id: ObjectId, c: &Commit, out: &mut Vec<u8>) -> Result<bool> {
        let parsed = c.parsed()?;
        if parsed.encoding.is_some_and(|e| !e.eq_ignore_ascii_case(b"utf-8") && !e.eq_ignore_ascii_case(b"utf8")) {
            return Ok(false);
        }
        let short = |id: ObjectId| short_hex(self.ctx, id, None);
        let (subject, body) = subject_and_body(parsed.message);
        for piece in &self.pieces {
            let ph = match piece {
                Piece::Lit(l) => {
                    out.extend_from_slice(l);
                    continue;
                }
                Piece::Ph(ph) => *ph,
            };
            let sig = |author: bool| {
                if author {
                    parsed.author()
                } else {
                    parsed.committer()
                }
            };
            match ph {
                "H" => out.extend_from_slice(id.to_string().as_bytes()),
                "h" => out.extend_from_slice(short(id)?.as_bytes()),
                "T" => out.extend_from_slice(parsed.tree().to_string().as_bytes()),
                "t" => out.extend_from_slice(short(parsed.tree())?.as_bytes()),
                "P" | "p" => {
                    for (i, p) in c.parents.iter().enumerate() {
                        if i > 0 {
                            out.push(b' ');
                        }
                        let text = if ph == "P" { p.to_string() } else { short(*p)? };
                        out.extend_from_slice(text.as_bytes());
                    }
                }
                "s" => out.extend_from_slice(&subject),
                "b" => out.extend_from_slice(body),
                "B" => out.extend_from_slice(parsed.message),
                "D" | "d" => {
                    let text = self.decorations.as_ref().map(|d| d.format(&id)).unwrap_or_default();
                    if ph == "d" && !text.is_empty() {
                        out.extend_from_slice(format!(" ({text})").as_bytes());
                    } else if ph == "D" {
                        out.extend_from_slice(text.as_bytes());
                    }
                }
                other => {
                    let s = sig(other.starts_with('a'))?;
                    match &other[1..] {
                        "n" => out.extend_from_slice(s.name),
                        "e" => out.extend_from_slice(s.email),
                        "t" => out.extend_from_slice(s.time()?.seconds.to_string().as_bytes()),
                        "I" => out.extend_from_slice(iso(s.time()?, true).as_bytes()),
                        "i" => out.extend_from_slice(iso(s.time()?, false).as_bytes()),
                        "r" => out.extend_from_slice(relative(s.time()?.seconds, self.now).as_bytes()),
                        _ => return Ok(false),
                    }
                }
            }
        }
        Ok(true)
    }
}

/// Settings and repository state that change what `git log` prints and that
/// this layer does not model.
fn log_unmodelled(ctx: &Ctx, pieces: &[Piece], decorate_given: bool) -> bool {
    let config = ctx.repo.config_snapshot();
    let set = |k: &str| config.string(k).is_some();
    let decorating = uses(pieces, &["D", "d"]);
    let common = ctx.repo.common_dir();
    config.boolean("log.showSignature") == Some(true)
        || set("i18n.logOutputEncoding")
        || set("core.abbrev")
        || (decorating && ((!decorate_given && set("log.decorate")) || set("log.excludeDecoration") || set("log.initialDecorationSet")))
        || (uses(pieces, &["ar", "cr"]) && !english_messages())
        || common.join("info/grafts").exists()
        || common.join("shallow").exists()
        || common.join("refs/replace").is_dir()
        || common.join("packed-refs").exists()
            && std::fs::read(common.join("packed-refs")).map(|b| b.find(b" refs/replace/").is_some()).unwrap_or(true)
}

// ------------------------------------------------------------------- walk --

/// git's revision walk over [tips] less everything reachable from
/// [hidden]: newest committer date first, the first queued first on a tie,
/// each commit once. Stops after [limit] commits when given.
fn date_order(
    repo: &gix::Repository,
    tips: &[ObjectId],
    hidden: &HashSet<ObjectId>,
    limit: Option<usize>,
    commits: &mut HashMap<ObjectId, Commit>,
) -> Result<Option<Vec<ObjectId>>> {
    let mut heap = BinaryHeap::new();
    let mut seen = HashSet::new();
    let mut seq = 0u64;
    // Start commits go in by date, ties in the order given.
    let mut starts = Vec::new();
    for &t in tips {
        if hidden.contains(&t) || !seen.insert(t) {
            continue;
        }
        if !commits.contains_key(&t) {
            let Some(c) = Commit::load(repo, t)? else {
                return Ok(None);
            };
            commits.insert(t, c);
        }
        starts.push(t);
    }
    starts.sort_by_key(|t| std::cmp::Reverse(commits[t].date));
    for t in starts {
        heap.push((commits[&t].date, std::cmp::Reverse(seq), t));
        seq += 1;
    }
    let mut out = Vec::new();
    while let Some((_, _, id)) = heap.pop() {
        if limit.is_some_and(|l| out.len() >= l) {
            break;
        }
        out.push(id);
        let parents = commits[&id].parents.clone();
        for p in parents {
            if hidden.contains(&p) || !seen.insert(p) {
                continue;
            }
            if !commits.contains_key(&p) {
                let Some(c) = Commit::load(repo, p)? else {
                    return Ok(None);
                };
                commits.insert(p, c);
            }
            heap.push((commits[&p].date, std::cmp::Reverse(seq), p));
            seq += 1;
        }
    }
    Ok(Some(out))
}

/// Everything reachable from [negatives].
fn reachable(repo: &gix::Repository, negatives: &[ObjectId]) -> Result<Option<HashSet<ObjectId>>> {
    let mut set = HashSet::new();
    let mut stack: Vec<ObjectId> = negatives.to_vec();
    while let Some(id) = stack.pop() {
        if !set.insert(id) {
            continue;
        }
        let Some(c) = Commit::load(repo, id)? else {
            return Ok(None);
        };
        stack.extend(c.parents);
    }
    Ok(Some(set))
}

/// git's `sort_in_topological_order` in graph order over [list] (the date
/// order walk): a stack seeded with the tips in list order, a parent pushed
/// once its last child is out.
fn topo_order(list: &[ObjectId], commits: &HashMap<ObjectId, Commit>) -> Vec<ObjectId> {
    let mut indegree: HashMap<ObjectId, u32> = list.iter().map(|id| (*id, 1)).collect();
    for id in list {
        for p in &commits[id].parents {
            if let Some(d) = indegree.get_mut(p) {
                *d += 1;
            }
        }
    }
    let mut stack: Vec<ObjectId> = list.iter().filter(|id| indegree[*id] == 1).copied().collect();
    stack.reverse();
    let mut out = Vec::with_capacity(list.len());
    while let Some(id) = stack.pop() {
        for p in &commits[&id].parents {
            if let Some(d) = indegree.get_mut(p) {
                if *d == 0 {
                    continue;
                }
                *d -= 1;
                if *d == 1 {
                    stack.push(*p);
                }
            }
        }
        indegree.insert(id, 0);
        out.push(id);
    }
    out
}

fn commit_of(ctx: &Ctx, spec: &str) -> Result<Option<ObjectId>> {
    let Some(Ok(id)) = resolve(ctx, spec)? else {
        return Ok(None);
    };
    let object = ctx.repo.find_object(id)?;
    match object.peel_tags_to_end() {
        Ok(o) if o.kind == gix::object::Kind::Commit => Ok(Some(o.id)),
        _ => Ok(None),
    }
}

enum Template {
    /// `format:`: a newline between commits.
    Separator(String),
    /// `tformat:`: a newline after each.
    Terminator(String),
}

fn template(arg: &str) -> Option<Template> {
    if let Some(f) = arg.strip_prefix("--format=") {
        return Some(Template::Terminator(f.to_string()));
    }
    let p = arg.strip_prefix("--pretty=")?;
    if let Some(f) = p.strip_prefix("format:") {
        Some(Template::Separator(f.to_string()))
    } else if let Some(f) = p.strip_prefix("tformat:") {
        Some(Template::Terminator(f.to_string()))
    } else if p.contains('%') {
        Some(Template::Terminator(p.to_string()))
    } else {
        None
    }
}

fn now() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0)
}

pub(crate) fn log(ctx: &Ctx, args: &[String]) -> Result<Option<Out>> {
    let mut limit: Option<usize> = None;
    let mut skip = 0usize;
    let mut topo = false;
    let mut decorate: Option<bool> = None;
    let mut tmpl: Option<Template> = None;
    let mut specs: Vec<&str> = Vec::new();
    let mut iter = args.iter();
    while let Some(a) = iter.next() {
        match a.as_str() {
            "-n" => limit = Some(or_none!(iter.next().and_then(|n| n.parse().ok()))),
            "--topo-order" => topo = true,
            "--no-color" => {}
            "--decorate" | "--decorate=short" => decorate = Some(false),
            "--decorate=full" => decorate = Some(true),
            "--" => {
                if iter.next().is_some() {
                    return Ok(None);
                }
            }
            s if s.starts_with("--max-count=") => limit = Some(or_none!(s["--max-count=".len()..].parse().ok())),
            s if s.starts_with("--skip=") => skip = or_none!(s["--skip=".len()..].parse().ok()),
            s if s.starts_with("-") && s.len() > 1 && s[1..].bytes().all(|b| b.is_ascii_digit()) => limit = Some(or_none!(s[1..].parse().ok())),
            s if s.starts_with("--format=") || s.starts_with("--pretty=") => tmpl = Some(or_none!(template(s))),
            s if s.starts_with('-') => return Ok(None),
            s => specs.push(s),
        }
    }
    let Some(tmpl) = tmpl else {
        return Ok(None);
    };
    let (fmt, separator) = match &tmpl {
        Template::Separator(f) => (f.as_str(), true),
        Template::Terminator(f) => (f.as_str(), false),
    };
    let Some(pieces) = parse_format(fmt) else {
        return Ok(None);
    };
    if log_unmodelled(ctx, &pieces, decorate.is_some()) {
        return Ok(None);
    }

    let mut positives = Vec::new();
    let mut negatives = Vec::new();
    if specs.is_empty() {
        specs.push("HEAD");
    }
    for spec in specs {
        if spec.contains("...") {
            return Ok(None);
        }
        if let Some((a, b)) = spec.split_once("..") {
            let a = if a.is_empty() { "HEAD" } else { a };
            let b = if b.is_empty() { "HEAD" } else { b };
            let (Some(a), Some(b)) = (commit_of(ctx, a)?, commit_of(ctx, b)?) else {
                return Ok(None);
            };
            negatives.push(a);
            positives.push(b);
        } else if let Some(neg) = spec.strip_prefix('^') {
            let Some(id) = commit_of(ctx, neg)? else {
                return Ok(None);
            };
            negatives.push(id);
        } else {
            let Some(id) = commit_of(ctx, spec)? else {
                return Ok(None);
            };
            positives.push(id);
        }
    }
    let Some(hidden) = reachable(&ctx.repo, &negatives)? else {
        return Ok(None);
    };

    let mut commits = HashMap::new();
    let stop = (!topo).then(|| limit.map(|l| l + skip)).flatten();
    let Some(mut order) = date_order(&ctx.repo, &positives, &hidden, stop, &mut commits)? else {
        return Ok(None);
    };
    if topo {
        order = topo_order(&order, &commits);
    }
    let shown = order.into_iter().skip(skip).take(limit.unwrap_or(usize::MAX));

    let decorations = if uses(&pieces, &["D", "d"]) { Some(load_decorations(ctx, decorate == Some(true))?) } else { None };
    let f = Formatter { ctx, pieces, decorations, now: now() };
    let mut out = Vec::new();
    for (i, id) in shown.enumerate() {
        if separator && i > 0 {
            out.push(b'\n');
        }
        if !f.expand(id, &commits[&id], &mut out)? {
            return Ok(None);
        }
        if !separator {
            out.push(b'\n');
        }
    }
    Ok(Some(Out::ok(out)))
}

/// `git show -s --format=<f> <commit>`: one commit, formatted once.
pub(crate) fn show_no_patch(ctx: &Ctx, args: &[String]) -> Result<Option<Out>> {
    let mut tmpl = None;
    let mut specs = Vec::new();
    for a in args {
        match a.as_str() {
            "-s" | "--no-patch" | "--no-color" => {}
            s if s.starts_with("--format=") || s.starts_with("--pretty=") => tmpl = Some(or_none!(template(s))),
            s if s.starts_with('-') => return Ok(None),
            s => specs.push(s),
        }
    }
    let (Some(tmpl), [spec]) = (tmpl, specs.as_slice()) else {
        return Ok(None);
    };
    let fmt = match &tmpl {
        Template::Separator(f) | Template::Terminator(f) => f,
    };
    let Some(pieces) = parse_format(fmt) else {
        return Ok(None);
    };
    if log_unmodelled(ctx, &pieces, false) {
        return Ok(None);
    }
    // `show` of a tag prints the tag first.
    let Some(Ok(id)) = resolve(ctx, spec)? else {
        return Ok(None);
    };
    let Some(commit) = Commit::load(&ctx.repo, id)? else {
        return Ok(None);
    };
    let decorations = if uses(&pieces, &["D", "d"]) { Some(load_decorations(ctx, false)?) } else { None };
    let f = Formatter { ctx, pieces, decorations, now: now() };
    let mut out = Vec::new();
    if !f.expand(id, &commit, &mut out)? {
        return Ok(None);
    }
    out.push(b'\n');
    Ok(Some(Out::ok(out)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn subjects_and_dates_read_like_git() {
        let (s, b) = subject_and_body(b"\nTitle  \nmore\n\nbody\n");
        assert_eq!(s, b"Title more");
        assert_eq!(b, b"body\n");
        assert_eq!(relative(0, 89), "89 seconds ago");
        assert_eq!(relative(0, 3600 * 30), "30 hours ago");
        assert_eq!(relative(0, 86400 * 400), "1 year, 1 month ago");
        let t = gix::date::Time { seconds: 1_763_460_000, offset: -5 * 3600 - 1800 };
        assert_eq!(iso(t, true), "2025-11-18T04:30:00-05:30");
    }
}
