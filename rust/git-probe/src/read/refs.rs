//! `for-each-ref --format`, `branch --format`, `branch -r` and
//! `worktree list --porcelain`.

use anyhow::Result;
use gix::bstr::ByteSlice;
use gix::ObjectId;

use super::log::{ref_target, subject_and_body, Commit};
use super::quote::c_style;
use super::revs::{abbrev_ref, exact_ref_exists, resolve, short_hex};
use super::{Ctx, Out};
use crate::engine::left_right_counts;

/// One listed ref and what its atoms read.
struct Row {
    name: String,
    /// The direct target, symbolic refs followed.
    id: ObjectId,
    symref_target: Option<String>,
    commit: Option<Commit>,
}

fn all_refs(ctx: &Ctx) -> Result<Option<Vec<Row>>> {
    let mut rows = Vec::new();
    for r in ctx.repo.references()?.all()? {
        let r = r.map_err(|e| anyhow::anyhow!("{e}"))?;
        let name = r.name().as_bstr().to_str_lossy().into_owned();
        let symref_target = match r.target() {
            gix::refs::TargetRef::Symbolic(n) => Some(n.as_bstr().to_str_lossy().into_owned()),
            gix::refs::TargetRef::Object(_) => None,
        };
        let Some(id) = ref_target(&ctx.repo, &r)? else {
            // A dangling symbolic ref: git warns about it.
            return Ok(None);
        };
        rows.push(Row { name, id, symref_target, commit: None });
    }
    rows.sort_by(|a, b| a.name.as_bytes().cmp(b.name.as_bytes()));
    Ok(Some(rows))
}

/// A literal `for-each-ref` pattern: the ref itself or anything under it.
fn pattern_matches(pattern: &str, name: &str) -> bool {
    let p = pattern.trim_end_matches('/');
    name == p || (name.starts_with(p) && name.as_bytes().get(p.len()) == Some(&b'/'))
}

enum Atom {
    RefName,
    RefShort,
    RefStrip(usize),
    ObjectName,
    ObjectShort,
    ObjectType,
    Head,
    Upstream,
    UpstreamShort,
    UpstreamTrack,
    UpstreamTrackShort,
    CommitterUnix,
    Subject,
}

enum Piece {
    Lit(Vec<u8>),
    Atom(Atom),
}

fn parse_format(f: &str) -> Option<Vec<Piece>> {
    let mut out = Vec::new();
    let mut lit = Vec::new();
    let mut rest = f;
    while let Some(c) = rest.chars().next() {
        if c != '%' {
            lit.extend_from_slice(c.to_string().as_bytes());
            rest = &rest[c.len_utf8()..];
            continue;
        }
        let after = &rest[1..];
        if let Some(r) = after.strip_prefix('%') {
            lit.push(b'%');
            rest = r;
        } else if let Some(inner) = after.strip_prefix('(') {
            let end = inner.find(')')?;
            let atom = match &inner[..end] {
                "refname" => Atom::RefName,
                "refname:short" => Atom::RefShort,
                "objectname" => Atom::ObjectName,
                "objectname:short" => Atom::ObjectShort,
                "objecttype" => Atom::ObjectType,
                "HEAD" => Atom::Head,
                "upstream" => Atom::Upstream,
                "upstream:short" => Atom::UpstreamShort,
                "upstream:track" => Atom::UpstreamTrack,
                "upstream:trackshort" => Atom::UpstreamTrackShort,
                "committerdate:unix" => Atom::CommitterUnix,
                "contents:subject" | "subject" => Atom::Subject,
                s => {
                    let n = s.strip_prefix("refname:lstrip=").or_else(|| s.strip_prefix("refname:strip="))?;
                    Atom::RefStrip(n.parse().ok().filter(|n| *n > 0)?)
                }
            };
            if !lit.is_empty() {
                out.push(Piece::Lit(std::mem::take(&mut lit)));
            }
            out.push(Piece::Atom(atom));
            rest = &inner[end + 1..];
        } else {
            // `%xx`: a byte in hex.
            let hex = after.get(..2)?;
            lit.push(u8::from_str_radix(hex, 16).ok()?);
            rest = &after[2..];
        }
    }
    if !lit.is_empty() {
        out.push(Piece::Lit(lit));
    }
    Some(out)
}

fn needs_commit(pieces: &[Piece]) -> bool {
    pieces.iter().any(|p| matches!(p, Piece::Atom(Atom::CommitterUnix | Atom::Subject)))
}

/// The upstream of a branch ref: None for no upstream, `Err(())` for a
/// setting this layer does not model.
fn upstream_of(ctx: &Ctx, name: &str) -> std::result::Result<Option<(String, Option<ObjectId>)>, ()> {
    if !name.starts_with("refs/heads/") {
        return Ok(None);
    }
    let full: gix::refs::FullName = name.try_into().map_err(|_| ())?;
    match ctx.repo.branch_remote_tracking_ref_name(full.as_ref(), gix::remote::Direction::Fetch) {
        None => {
            let branch = &name["refs/heads/".len()..];
            let config = ctx.repo.config_snapshot();
            let configured = ["merge", "remote"].iter().any(|k| config.string(format!("branch.{branch}.{k}").as_str()).is_some());
            if configured {
                Err(())
            } else {
                Ok(None)
            }
        }
        Some(Err(_)) => Err(()),
        Some(Ok(tracking)) => {
            let id = match ctx.repo.try_find_reference(tracking.as_ref()).map_err(|_| ())? {
                Some(mut r) => Some(r.peel_to_id().map_err(|_| ())?.detach()),
                None => None,
            };
            Ok(Some((tracking.as_bstr().to_str_lossy().into_owned(), id)))
        }
    }
}

fn strip_components(name: &str, n: usize) -> String {
    name.splitn(n + 1, '/').nth(n).unwrap_or("").to_string()
}

/// One ref through [pieces]; None when an atom reads something this layer
/// leaves to git.
fn render(ctx: &Ctx, row: &Row, pieces: &[Piece], head: Option<&str>) -> Result<Option<Vec<u8>>> {
    let mut out = Vec::new();
    for piece in pieces {
        let atom = match piece {
            Piece::Lit(l) => {
                out.extend_from_slice(l);
                continue;
            }
            Piece::Atom(a) => a,
        };
        let text: String = match atom {
            Atom::RefName => row.name.clone(),
            Atom::RefShort => match short_ref(ctx, &row.name)? {
                Some(s) => s,
                None => return Ok(None),
            },
            Atom::RefStrip(n) => strip_components(&row.name, *n),
            Atom::ObjectName => row.id.to_string(),
            Atom::ObjectShort => short_hex(ctx, row.id, None)?,
            Atom::ObjectType => ctx.repo.find_header(row.id)?.kind().to_string(),
            Atom::Head => if Some(row.name.as_str()) == head { "*" } else { " " }.into(),
            Atom::Upstream | Atom::UpstreamShort | Atom::UpstreamTrack | Atom::UpstreamTrackShort => {
                let Ok(upstream) = upstream_of(ctx, &row.name) else {
                    return Ok(None);
                };
                let Some((tracking, tip)) = upstream else {
                    continue;
                };
                match atom {
                    Atom::Upstream => tracking,
                    Atom::UpstreamShort => match short_ref(ctx, &tracking)? {
                        Some(s) => s,
                        None => return Ok(None),
                    },
                    _ => {
                        let Some(tip) = tip else {
                            if matches!(atom, Atom::UpstreamTrack) {
                                out.extend_from_slice(b"[gone]");
                                continue;
                            }
                            return Ok(None);
                        };
                        let (behind, ahead) = left_right_counts(&ctx.repo, tip, row.id)?;
                        if matches!(atom, Atom::UpstreamTrackShort) {
                            match (ahead, behind) {
                                (0, 0) => "=",
                                (_, 0) => ">",
                                (0, _) => "<",
                                _ => "<>",
                            }
                            .into()
                        } else {
                            match (ahead, behind) {
                                (0, 0) => String::new(),
                                (a, 0) => format!("[ahead {a}]"),
                                (0, b) => format!("[behind {b}]"),
                                (a, b) => format!("[ahead {a}, behind {b}]"),
                            }
                        }
                    }
                }
            }
            Atom::CommitterUnix => {
                let Some(c) = &row.commit else { return Ok(None) };
                c.date.to_string()
            }
            Atom::Subject => {
                let Some(c) = &row.commit else { return Ok(None) };
                let parsed = c.parsed()?;
                if parsed.encoding.is_some() {
                    return Ok(None);
                }
                out.extend_from_slice(&subject_and_body(parsed.message).0);
                continue;
            }
        };
        out.extend_from_slice(text.as_bytes());
    }
    Ok(Some(out))
}

/// git's `shorten_unambiguous_ref`, including `refs/remotes/<r>/HEAD` as
/// `<r>`; None when it would keep more of the name.
fn short_ref(ctx: &Ctx, full: &str) -> Result<Option<String>> {
    if let Some(remote) = full.strip_prefix("refs/remotes/").and_then(|r| r.strip_suffix("/HEAD")) {
        let taken = [format!("refs/{remote}"), format!("refs/tags/{remote}"), format!("refs/heads/{remote}"), format!("refs/remotes/{remote}")];
        let mut ambiguous = ctx.repo.git_dir().join(remote).exists();
        for c in &taken {
            ambiguous |= exact_ref_exists(ctx, c)?;
        }
        if !ambiguous {
            return Ok(Some(remote.to_string()));
        }
    }
    abbrev_ref(ctx, full)
}

#[derive(PartialEq, Eq)]
enum SortKey {
    RefName,
    CommitterDate,
}

struct Listing {
    format: Vec<Piece>,
    sort: Option<(SortKey, bool)>,
    count: Option<usize>,
    contains: Option<ObjectId>,
    patterns: Vec<String>,
}

/// Lists refs the way `for-each-ref` does; None when something is left to
/// git.
fn list(ctx: &Ctx, l: Listing) -> Result<Option<Out>> {
    let Some(mut rows) = all_refs(ctx)? else {
        return Ok(None);
    };
    rows.retain(|r| l.patterns.is_empty() || l.patterns.iter().any(|p| pattern_matches(p, &r.name)));
    let wants_commit = needs_commit(&l.format) || l.sort.as_ref().is_some_and(|(k, _)| *k == SortKey::CommitterDate) || l.contains.is_some();
    if wants_commit {
        for r in &mut rows {
            match Commit::load(&ctx.repo, r.id)? {
                Some(c) => r.commit = Some(c),
                None => return Ok(None),
            }
        }
    }
    if let Some(want) = l.contains {
        let mut kept = Vec::new();
        for r in rows {
            if is_ancestor(ctx, want, r.id) {
                kept.push(r);
            }
        }
        rows = kept;
    }
    if let Some((key, reverse)) = &l.sort {
        // The key, then the ref name as git's tie-break, never reversed.
        rows.sort_by(|a, b| {
            let primary = match key {
                SortKey::RefName => a.name.as_bytes().cmp(b.name.as_bytes()),
                SortKey::CommitterDate => {
                    let d = |r: &Row| r.commit.as_ref().map_or(0, |c| c.date);
                    d(a).cmp(&d(b))
                }
            };
            let primary = if *reverse { primary.reverse() } else { primary };
            primary.then_with(|| a.name.as_bytes().cmp(b.name.as_bytes()))
        });
    }
    let head = ctx.repo.head()?.referent_name().map(|n| n.as_bstr().to_str_lossy().into_owned());
    let mut out = Vec::new();
    for r in rows.iter().take(l.count.unwrap_or(usize::MAX)) {
        let Some(line) = render(ctx, r, &l.format, head.as_deref())? else {
            return Ok(None);
        };
        out.extend_from_slice(&line);
        out.push(b'\n');
    }
    Ok(Some(Out::ok(out)))
}

/// Whether [tip] contains [want]: [want] is their only merge base. No merge
/// base at all is an error from gix.
fn is_ancestor(ctx: &Ctx, want: ObjectId, tip: ObjectId) -> bool {
    want == tip || ctx.repo.merge_bases_many(want, &[tip]).is_ok_and(|b| b.len() == 1 && b[0].detach() == want)
}

fn sort_key(s: &str) -> Option<(SortKey, bool)> {
    let (reverse, key) = match s.strip_prefix('-') {
        Some(k) => (true, k),
        None => (false, s),
    };
    let key = match key {
        "refname" => SortKey::RefName,
        "committerdate" => SortKey::CommitterDate,
        _ => return None,
    };
    Some((key, reverse))
}

fn commit_arg(ctx: &Ctx, spec: &str) -> Result<Option<ObjectId>> {
    let Some(Ok(id)) = resolve(ctx, spec)? else {
        return Ok(None);
    };
    Ok(Commit::load(&ctx.repo, id)?.map(|_| id))
}

pub(crate) fn for_each_ref(ctx: &Ctx, args: &[String]) -> Result<Option<Out>> {
    let mut format = None;
    let mut sort = None;
    let mut count = None;
    let mut contains = None;
    let mut patterns = Vec::new();
    let mut iter = args.iter();
    while let Some(a) = iter.next() {
        match a.as_str() {
            "--contains" => {
                let Some(id) = commit_arg(ctx, or_none!(iter.next()))? else {
                    return Ok(None);
                };
                contains = Some(id);
            }
            s if s.starts_with("--format=") => format = Some(or_none!(parse_format(&s["--format=".len()..]))),
            s if s.starts_with("--sort=") => {
                if sort.is_some() {
                    return Ok(None);
                }
                sort = Some(or_none!(sort_key(&s["--sort=".len()..])));
            }
            s if s.starts_with("--count=") => count = Some(or_none!(s["--count=".len()..].parse().ok())),
            s if s.starts_with('-') => return Ok(None),
            s if s.contains(['*', '?', '[', '\\']) => return Ok(None),
            s => patterns.push(s.to_string()),
        }
    }
    let Some(format) = format else {
        return Ok(None);
    };
    list(ctx, Listing { format, sort, count, contains, patterns })
}

pub(crate) fn branch(ctx: &Ctx, args: &[String]) -> Result<Option<Out>> {
    let config = ctx.repo.config_snapshot();
    let column = ["column.ui", "column.branch"].iter().any(|k| config.string(*k).is_some());
    if config.string("branch.sort").is_some() || column {
        return Ok(None);
    }
    drop(config);
    match args {
        [f] if f.starts_with("--format=") => {
            // A detached HEAD lists itself first.
            let Some(format) = parse_format(&f["--format=".len()..]) else {
                return Ok(None);
            };
            if ctx.repo.head()?.referent_name().is_none() {
                return Ok(None);
            }
            list(ctx, Listing { format, sort: None, count: None, contains: None, patterns: vec!["refs/heads".into()] })
        }
        [r] if r == "-r" || r == "--remotes" => remote_branches(ctx, None),
        [r, c, spec] if (r == "-r" || r == "--remotes") && c == "--contains" => {
            let Some(id) = commit_arg(ctx, spec)? else {
                return Ok(None);
            };
            remote_branches(ctx, Some(id))
        }
        _ => Ok(None),
    }
}

/// `git branch -r`: two spaces, the name under `refs/remotes/`, and a
/// symbolic ref's target after `->`.
fn remote_branches(ctx: &Ctx, contains: Option<ObjectId>) -> Result<Option<Out>> {
    let Some(rows) = all_refs(ctx)? else {
        return Ok(None);
    };
    let mut out = Vec::new();
    for r in rows.iter().filter(|r| r.name.starts_with("refs/remotes/")) {
        if let Some(want) = contains {
            if Commit::load(&ctx.repo, r.id)?.is_none() {
                return Ok(None);
            }
            if !is_ancestor(ctx, want, r.id) {
                continue;
            }
        }
        out.extend_from_slice(b"  ");
        out.extend_from_slice(r.name["refs/remotes/".len()..].as_bytes());
        if let Some(t) = &r.symref_target {
            let Some(t) = t.strip_prefix("refs/remotes/") else {
                return Ok(None);
            };
            out.extend_from_slice(b" -> ");
            out.extend_from_slice(t.as_bytes());
        }
        out.push(b'\n');
    }
    Ok(Some(Out::ok(out)))
}

// -------------------------------------------------------------- worktrees --

/// What a worktree's HEAD file says.
enum Head {
    Branch(String, Option<ObjectId>),
    Detached(ObjectId),
}

fn read_head(ctx: &Ctx, file: &std::path::Path) -> Result<Option<Head>> {
    let text = std::fs::read_to_string(file)?;
    let text = text.trim_end();
    if let Some(name) = text.strip_prefix("ref: ") {
        let Ok(full) = gix::refs::FullName::try_from(name) else {
            return Ok(None);
        };
        let id = match ctx.repo.try_find_reference(full.as_ref())? {
            Some(mut r) => Some(r.peel_to_id()?.detach()),
            None => None,
        };
        return Ok(Some(Head::Branch(name.to_string(), id)));
    }
    Ok(ObjectId::from_hex(text.as_bytes()).ok().map(Head::Detached))
}

pub(crate) fn worktree(ctx: &Ctx, args: &[String]) -> Result<Option<Out>> {
    if !matches!(args, [l, p] if l == "list" && p == "--porcelain") {
        return Ok(None);
    }
    let common = gix::path::realpath(ctx.repo.common_dir())?;
    if common.file_name() != Some(std::ffi::OsStr::new(".git")) {
        return Ok(None);
    }
    let Some(main) = common.parent() else {
        return Ok(None);
    };
    let mut entries: Vec<(String, Head, Option<String>)> = Vec::new();
    let Some(head) = read_head(ctx, &common.join("HEAD"))? else {
        return Ok(None);
    };
    let Some(main) = main.to_str() else {
        return Ok(None);
    };
    entries.push((main.to_string(), head, None));

    let mut linked = Vec::new();
    if let Ok(dir) = std::fs::read_dir(common.join("worktrees")) {
        for e in dir {
            let admin = e?.path();
            let gitdir = std::fs::read_to_string(admin.join("gitdir"))?;
            let gitdir = gitdir.trim_end();
            let Some(path) = gitdir.strip_suffix("/.git") else {
                return Ok(None);
            };
            // Relative paths, and folders gone missing (git calls those
            // prunable), are left to git.
            if !std::path::Path::new(path).is_absolute() || !std::path::Path::new(gitdir).exists() {
                return Ok(None);
            }
            let Some(head) = read_head(ctx, &admin.join("HEAD"))? else {
                return Ok(None);
            };
            let locked = match std::fs::read(admin.join("locked")) {
                Ok(reason) => {
                    let reason = reason.strip_suffix(b"\n").unwrap_or(&reason);
                    Some(c_style(reason, true).to_str_lossy().into_owned())
                }
                Err(_) => None,
            };
            linked.push((path.to_string(), head, locked));
        }
    }
    let ignore_case = ctx.repo.config_snapshot().boolean("core.ignoreCase").unwrap_or(false);
    linked.sort_by(|a, b| if ignore_case { a.0.to_ascii_lowercase().cmp(&b.0.to_ascii_lowercase()) } else { a.0.cmp(&b.0) });
    entries.extend(linked);

    let null = ObjectId::null(ctx.repo.object_hash());
    let mut out = String::new();
    for (path, head, locked) in entries {
        out.push_str(&format!("worktree {path}\n"));
        match head {
            Head::Branch(name, id) => {
                out.push_str(&format!("HEAD {}\nbranch {name}\n", id.unwrap_or(null)));
            }
            Head::Detached(id) => out.push_str(&format!("HEAD {id}\ndetached\n")),
        }
        match locked.as_deref() {
            Some("") => out.push_str("locked\n"),
            Some(reason) => out.push_str(&format!("locked {reason}\n")),
            None => {}
        }
        out.push('\n');
    }
    Ok(Some(Out::ok(out)))
}
