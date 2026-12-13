//! `rev-parse`, `symbolic-ref`, `rev-list --count` and `merge-base`.

use anyhow::Result;
use gix::bstr::ByteSlice;
use gix::prelude::ObjectIdExt;
use gix::ObjectId;

use super::{Ctx, Out};
use crate::engine::left_right_counts;

/// Why a revision did not resolve, worded as git words it.
pub(crate) enum RevErr {
    NoUpstream(String),
    /// git says "unknown revision" for the whole argument.
    Unknown,
}

/// A spec this layer trusts gix to read the way git does: no reflog or
/// message searches, no options, nothing ambiguous-looking.
fn plain_spec(spec: &str) -> bool {
    !spec.is_empty()
        && !spec.starts_with('-')
        && !spec.contains(":/")
        && !spec.contains(char::is_whitespace)
        && !spec.contains("@{-")
        && spec.split("@{").skip(1).all(|tail| is_upstream_suffix(&format!("@{{{tail}")))
}

fn is_upstream_suffix(s: &str) -> bool {
    let lower = s.to_ascii_lowercase();
    lower == "@{u}" || lower == "@{upstream}"
}

/// `X@{u}` split into its branch part (`""` for the current branch).
fn upstream_of(spec: &str) -> Option<&str> {
    let at = spec.rfind("@{")?;
    is_upstream_suffix(&spec[at..]).then(|| &spec[..at])
}

/// The current branch's short name, or None when HEAD is detached.
pub(crate) fn current_branch(ctx: &Ctx) -> Result<Option<String>> {
    let head = ctx.repo.head()?;
    Ok(head.referent_name().and_then(|n| n.as_bstr().strip_prefix(b"refs/heads/").map(|s| s.to_str_lossy().into_owned())))
}

/// The full name of [branch]'s upstream, which must exist as a ref; None when
/// git would answer with something this layer does not model.
pub(crate) fn upstream_ref(ctx: &Ctx, branch: &str) -> Result<Option<std::result::Result<gix::refs::FullName, RevErr>>> {
    let branch = if branch.is_empty() || branch == "HEAD" {
        match current_branch(ctx)? {
            Some(b) => b,
            None => return Ok(None),
        }
    } else {
        branch.to_string()
    };
    let full: gix::refs::FullName = match format!("refs/heads/{branch}").try_into() {
        Ok(f) => f,
        Err(_) => return Ok(None),
    };
    if ctx.repo.try_find_reference(full.as_ref())?.is_none() {
        // "no such branch" - but an unborn current branch still has config.
        if current_branch(ctx)?.as_deref() != Some(branch.as_str()) {
            return Ok(None);
        }
    }
    match ctx.repo.branch_remote_tracking_ref_name(full.as_ref(), gix::remote::Direction::Fetch) {
        None => {
            // No `branch.<name>.merge` at all is the plain "no upstream".
            let config = ctx.repo.config_snapshot();
            if config.string(format!("branch.{branch}.merge").as_str()).is_some()
                || config.string(format!("branch.{branch}.remote").as_str()).is_some()
            {
                return Ok(None);
            }
            Ok(Some(Err(RevErr::NoUpstream(branch))))
        }
        Some(Err(_)) => Ok(None),
        Some(Ok(tracking)) => {
            if ctx.repo.try_find_reference(tracking.as_ref())?.is_none() {
                return Ok(None);
            }
            Ok(Some(Ok(tracking)))
        }
    }
}

/// [spec] to an object id; None when it is a spec this layer leaves to git.
pub(crate) fn resolve(ctx: &Ctx, spec: &str) -> Result<Option<std::result::Result<ObjectId, RevErr>>> {
    if !plain_spec(spec) {
        return Ok(None);
    }
    if let Some(branch) = upstream_of(spec) {
        return Ok(match upstream_ref(ctx, branch)? {
            None => None,
            Some(Err(e)) => Some(Err(e)),
            Some(Ok(full)) => {
                let mut r = ctx.repo.find_reference(full.as_ref())?;
                Some(Ok(r.peel_to_id()?.detach()))
            }
        });
    }
    match ctx.repo.rev_parse_single(spec) {
        Ok(id) => Ok(Some(Ok(id.detach()))),
        Err(e) => {
            let text = format!("{e:?}").to_ascii_lowercase();
            if text.contains("ambiguous") {
                return Ok(None);
            }
            Ok(Some(Err(RevErr::Unknown)))
        }
    }
}

fn unknown_revision(arg: &str) -> String {
    format!(
        "fatal: ambiguous argument '{arg}': unknown revision or path not in the working tree.\n\
         Use '--' to separate paths from revisions, like this:\n\
         'git <command> [<revision>...] -- [<file>...]'\n"
    )
}

fn rev_err_out(arg: &str, e: RevErr) -> Out {
    match e {
        RevErr::NoUpstream(b) => Out::fail(128, format!("fatal: no upstream configured for branch '{b}'\n")),
        RevErr::Unknown => Out::fail(128, unknown_revision(arg)),
    }
}

/// [id] abbreviated the way `--short[=n]` does.
pub(crate) fn short_hex(ctx: &Ctx, id: ObjectId, min: Option<usize>) -> Result<String> {
    let Some(min) = min else {
        return Ok(id.attach(&ctx.repo).shorten()?.to_string());
    };
    let min = min.clamp(4, id.kind().len_in_hex());
    let candidate = gix::odb::store::prefix::disambiguate::Candidate::new(id, min)?;
    Ok(match ctx.repo.objects.disambiguate_prefix(candidate)? {
        Some(prefix) => prefix.to_string(),
        None => id.to_hex_with_len(min).to_string(),
    })
}

/// A ref's name abbreviated as `--abbrev-ref` does, or None when the short
/// name would be ambiguous (git then keeps more of it).
pub(crate) fn abbrev_ref(ctx: &Ctx, full: &str) -> Result<Option<String>> {
    let short = ["refs/heads/", "refs/remotes/", "refs/tags/"].iter().find_map(|p| full.strip_prefix(p));
    let Some(short) = short else {
        return Ok(None);
    };
    let candidates = [
        format!("refs/{short}"),
        format!("refs/tags/{short}"),
        format!("refs/heads/{short}"),
        format!("refs/remotes/{short}"),
        format!("refs/remotes/{short}/HEAD"),
    ];
    for c in &candidates {
        if c != full && exact_ref_exists(ctx, c)? {
            return Ok(None);
        }
    }
    if ctx.repo.git_dir().join(short).exists() || ctx.repo.common_dir().join(short).exists() {
        return Ok(None);
    }
    Ok(Some(short.to_string()))
}

pub(crate) fn exact_ref_exists(ctx: &Ctx, full: &str) -> Result<bool> {
    let Ok(name) = gix::refs::FullName::try_from(full) else {
        return Ok(false);
    };
    Ok(ctx.repo.try_find_reference(name.as_ref())?.is_some_and(|r| r.name().as_bstr() == full.as_bytes()))
}

/// `--abbrev-ref` / `--symbolic-full-name` of one spec.
enum Symbolic {
    Abbrev,
    Full,
}

fn symbolic_name(ctx: &Ctx, spec: &str, mode: &Symbolic) -> Result<Option<Out>> {
    let full: String = if spec == "HEAD" {
        let head = ctx.repo.head()?;
        if head.is_unborn() {
            return Ok(None);
        }
        match head.referent_name() {
            Some(n) => n.as_bstr().to_str_lossy().into_owned(),
            None => return Ok(Some(Out::ok("HEAD\n"))),
        }
    } else if let Some(branch) = upstream_of(spec) {
        if !plain_spec(spec) {
            return Ok(None);
        }
        match upstream_ref(ctx, branch)? {
            None => return Ok(None),
            Some(Err(e)) => return Ok(Some(rev_err_out(spec, e))),
            Some(Ok(full)) => full.as_bstr().to_str_lossy().into_owned(),
        }
    } else if spec.starts_with("refs/heads/") || spec.starts_with("refs/remotes/") {
        if !exact_ref_exists(ctx, spec)? {
            return Ok(None);
        }
        spec.to_string()
    } else if exact_ref_exists(ctx, &format!("refs/heads/{spec}"))? && abbrev_ref(ctx, &format!("refs/heads/{spec}"))?.as_deref() == Some(spec) {
        format!("refs/heads/{spec}")
    } else {
        return Ok(None);
    };
    let text = match mode {
        Symbolic::Full => full,
        Symbolic::Abbrev => match abbrev_ref(ctx, &full)? {
            Some(s) => s,
            None => return Ok(None),
        },
    };
    Ok(Some(Out::ok(format!("{text}\n"))))
}

pub(crate) fn rev_parse(ctx: &Ctx, args: &[String]) -> Result<Option<Out>> {
    enum Item<'a> {
        InsideWorkTree,
        TopLevel,
        GitDir,
        CommonDir,
        Spec(&'a str),
        DashDash,
    }
    let mut verify = false;
    let mut quiet = false;
    let mut short: Option<Option<usize>> = None;
    let mut symbolic: Option<Symbolic> = None;
    let mut absolute = false;
    let mut items = Vec::new();
    let mut iter = args.iter();
    while let Some(a) = iter.next() {
        match a.as_str() {
            "--verify" => verify = true,
            "-q" | "--quiet" => quiet = true,
            "--short" => short = Some(None),
            "--abbrev-ref" => symbolic = Some(Symbolic::Abbrev),
            "--symbolic-full-name" => symbolic = Some(Symbolic::Full),
            "--path-format=absolute" => absolute = true,
            "--is-inside-work-tree" => items.push(Item::InsideWorkTree),
            "--show-toplevel" => items.push(Item::TopLevel),
            "--git-dir" => items.push(Item::GitDir),
            "--git-common-dir" => items.push(Item::CommonDir),
            "--" => {
                if iter.next().is_some() {
                    return Ok(None);
                }
                items.push(Item::DashDash);
            }
            s if s.starts_with("--short=") => match s["--short=".len()..].parse() {
                Ok(n) => short = Some(Some(n)),
                Err(_) => return Ok(None),
            },
            s if s.starts_with('-') => return Ok(None),
            s => items.push(Item::Spec(s)),
        }
    }

    let specs = items.iter().filter(|i| matches!(i, Item::Spec(_))).count();
    if verify {
        if specs != 1 || items.len() != 1 {
            return Ok(None);
        }
    } else if quiet {
        return Ok(None);
    }
    if short.is_some() && specs == 0 {
        if verify || items.is_empty() {
            return Ok(Some(Out::fail(128, "fatal: Needed a single revision\n")));
        }
        return Ok(None);
    }
    if short.is_some() && symbolic.is_some() {
        return Ok(None);
    }

    let mut out = Vec::new();
    for item in &items {
        match item {
            Item::InsideWorkTree => out.extend_from_slice(b"true\n"),
            Item::TopLevel => {
                out.extend_from_slice(slash_path(&ctx.top).as_bytes());
                out.push(b'\n');
            }
            Item::GitDir | Item::CommonDir => {
                let dir = match item {
                    Item::GitDir => ctx.repo.git_dir(),
                    _ => ctx.repo.common_dir(),
                };
                let real = gix::path::realpath(dir)?;
                let plain = ctx.repo.git_dir() == ctx.repo.common_dir() && real == ctx.top.join(".git");
                if absolute {
                    out.extend_from_slice(slash_path(&real).as_bytes());
                } else if plain && ctx.at_top() {
                    out.extend_from_slice(b".git");
                } else if matches!(item, Item::GitDir) {
                    out.extend_from_slice(slash_path(&real).as_bytes());
                } else {
                    return Ok(None);
                }
                out.push(b'\n');
            }
            Item::DashDash => {
                if verify {
                    return Ok(None);
                }
                out.extend_from_slice(b"--\n");
            }
            Item::Spec(spec) => {
                if let Some(mode) = &symbolic {
                    match symbolic_name(ctx, spec, mode)? {
                        Some(o) if o.code == 0 => out.extend_from_slice(&o.stdout),
                        Some(o) => return Ok(Some(o)),
                        None => return Ok(None),
                    }
                    continue;
                }
                if spec.starts_with('^') || spec.contains("..") {
                    return Ok(None);
                }
                match resolve(ctx, spec)? {
                    None => return Ok(None),
                    Some(Ok(id)) => {
                        let hex = match short {
                            Some(min) => short_hex(ctx, id, min)?,
                            None => id.to_string(),
                        };
                        out.extend_from_slice(hex.as_bytes());
                        out.push(b'\n');
                    }
                    Some(Err(e)) => {
                        if verify {
                            return Ok(Some(if quiet { Out::fail(1, "") } else { Out::fail(128, "fatal: Needed a single revision\n") }));
                        }
                        return match e {
                            RevErr::NoUpstream(_) => Ok(Some(rev_err_out(spec, e))),
                            // git also echoes the argument to stdout first.
                            RevErr::Unknown => Ok(None),
                        };
                    }
                }
            }
        }
    }
    Ok(Some(Out::ok(out)))
}

fn slash_path(p: &std::path::Path) -> String {
    p.to_string_lossy().replace('\\', "/")
}

pub(crate) fn symbolic_ref(ctx: &Ctx, args: &[String]) -> Result<Option<Out>> {
    let mut quiet = false;
    let mut short = false;
    let mut names = Vec::new();
    for a in args {
        match a.as_str() {
            "-q" | "--quiet" => quiet = true,
            "--short" => short = true,
            s if s.starts_with('-') => return Ok(None),
            s => names.push(s),
        }
    }
    // A second name is a write.
    let [name] = names.as_slice() else {
        return Ok(None);
    };
    if *name != "HEAD" && !name.starts_with("refs/") {
        return Ok(None);
    }
    let not_symbolic = || {
        if quiet {
            Out::fail(1, "")
        } else {
            Out::fail(128, format!("fatal: ref {name} is not a symbolic ref\n"))
        }
    };
    let reference = match ctx.repo.refs.try_find(*name) {
        Ok(Some(r)) if r.name.as_bstr() == name.as_bytes() => r,
        Ok(None) => return Ok(Some(not_symbolic())),
        _ => return Ok(None),
    };
    let target = match reference.target {
        gix::refs::Target::Symbolic(t) => t,
        gix::refs::Target::Object(_) => return Ok(Some(not_symbolic())),
    };
    let full = target.as_bstr().to_str_lossy().into_owned();
    let text = if short {
        match abbrev_ref(ctx, &full)? {
            Some(s) => s,
            None => return Ok(None),
        }
    } else {
        full
    };
    Ok(Some(Out::ok(format!("{text}\n"))))
}

pub(crate) fn rev_list(ctx: &Ctx, args: &[String]) -> Result<Option<Out>> {
    let mut count = false;
    let mut left_right = false;
    let mut revs = Vec::new();
    // A trailing `--` (no paths) changes only how git words a bad revision,
    // so with it errors are left to git.
    let (args, dashes) = match args.split_last() {
        Some((last, rest)) if last == "--" => (rest, true),
        _ => (args, false),
    };
    for a in args {
        match a.as_str() {
            "--count" => count = true,
            "--left-right" => left_right = true,
            s if s.starts_with('-') => return Ok(None),
            s => revs.push(s),
        }
    }
    if !count || revs.is_empty() {
        return Ok(None);
    }

    let mut tips = Vec::new();
    let mut hidden = Vec::new();
    let mut symmetric: Option<(ObjectId, ObjectId)> = None;
    for arg in &revs {
        let get = |spec: &str| -> Result<Option<std::result::Result<ObjectId, RevErr>>> { resolve(ctx, if spec.is_empty() { "HEAD" } else { spec }) };
        macro_rules! id {
            ($spec:expr) => {
                match get($spec)? {
                    None => return Ok(None),
                    Some(Err(_)) if dashes => return Ok(None),
                    Some(Err(e)) => return Ok(Some(rev_err_out(arg, e))),
                    Some(Ok(id)) => id,
                }
            };
        }
        if let Some((a, b)) = arg.split_once("...") {
            if symmetric.is_some() || revs.len() != 1 {
                return Ok(None);
            }
            symmetric = Some((id!(a), id!(b)));
        } else if let Some((a, b)) = arg.split_once("..") {
            hidden.push(id!(a));
            tips.push(id!(b));
        } else if let Some(neg) = arg.strip_prefix('^') {
            hidden.push(id!(neg));
        } else {
            tips.push(id!(arg));
        }
    }

    let peel = |id: ObjectId| -> Result<ObjectId> { Ok(ctx.repo.find_object(id)?.peel_to_commit()?.id) };
    if let Some((a, b)) = symmetric {
        let (l, r) = left_right_counts(&ctx.repo, peel(a)?, peel(b)?)?;
        let text = if left_right { format!("{l}\t{r}\n") } else { format!("{}\n", l + r) };
        return Ok(Some(Out::ok(text)));
    }
    if left_right {
        // Without `...` every commit is on the right.
        return Ok(None);
    }
    let tips: Vec<ObjectId> = tips.into_iter().map(peel).collect::<Result<_>>()?;
    let hidden: Vec<ObjectId> = hidden.into_iter().map(peel).collect::<Result<_>>()?;
    if tips.is_empty() {
        return Ok(Some(Out::ok("0\n")));
    }
    let n = if hidden.is_empty() {
        ctx.repo.rev_walk(tips).all()?.count()
    } else {
        let mut n = 0usize;
        for info in ctx.repo.rev_walk(tips).with_hidden(hidden).all()? {
            info?;
            n += 1;
        }
        n
    };
    Ok(Some(Out::ok(format!("{n}\n"))))
}

pub(crate) fn merge_base(ctx: &Ctx, args: &[String]) -> Result<Option<Out>> {
    let mut is_ancestor = false;
    let mut revs = Vec::new();
    for a in args {
        match a.as_str() {
            "--is-ancestor" => is_ancestor = true,
            s if s.starts_with('-') => return Ok(None),
            s => revs.push(s),
        }
    }
    let [a, b] = revs.as_slice() else {
        return Ok(None);
    };
    let mut ids = Vec::new();
    for spec in [a, b] {
        let id = match resolve(ctx, spec)? {
            None => return Ok(None),
            Some(Ok(id)) => ctx.repo.find_object(id)?.peel_to_commit()?.id,
            Some(Err(RevErr::Unknown)) => {
                return Ok(Some(Out::fail(128, format!("fatal: Not a valid object name {spec}\n"))));
            }
            Some(Err(e)) => return Ok(Some(rev_err_out(spec, e))),
        };
        ids.push(id);
    }
    let bases = ctx.repo.merge_bases_many(ids[0], &[ids[1]])?;
    if is_ancestor {
        let yes = ids[0] == ids[1] || bases.iter().any(|b| b.detach() == ids[0]);
        return Ok(Some(if yes { Out::ok("") } else { Out::fail(1, "") }));
    }
    match bases.as_slice() {
        [] => Ok(Some(Out::fail(1, ""))),
        [one] => Ok(Some(Out::ok(format!("{}\n", one.detach())))),
        // git picks one of several by its own walk order.
        _ => Ok(None),
    }
}
