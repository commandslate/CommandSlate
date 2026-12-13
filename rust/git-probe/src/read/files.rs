//! `remote`, `ls-files`, `check-ignore` and `show <rev>:<path>`.

use anyhow::Result;
use gix::bstr::{BStr, BString, ByteSlice};
use std::sync::atomic::AtomicBool;

use super::quote::c_style;
use super::{quote_path_config, Ctx, Out};

fn has_section(ctx: &Ctx, name: &str) -> bool {
    let config = ctx.repo.config_snapshot();
    config.plumbing().sections_by_name(name).is_some_and(|mut s| s.next().is_some())
}

/// The raw `remote.<name>.url` values, in order.
fn remote_values(ctx: &Ctx, name: &str, key: &str) -> Vec<BString> {
    let config = ctx.repo.config_snapshot();
    config.plumbing().strings_by("remote", Some(name.as_bytes().as_bstr()), key).unwrap_or_default()
}

pub(crate) fn remote(ctx: &Ctx, args: &[String]) -> Result<Option<Out>> {
    // `url.<base>.insteadOf` rewrites what get-url and -v print.
    if has_section(ctx, "url") {
        return Ok(None);
    }
    let names: Vec<String> = ctx.repo.remote_names().into_iter().map(|n| n.to_str_lossy().into_owned()).collect();
    match args {
        [] => {
            let mut out = String::new();
            for n in &names {
                out.push_str(n);
                out.push('\n');
            }
            Ok(Some(Out::ok(out)))
        }
        [v] if v == "-v" || v == "--verbose" => {
            let mut out = Vec::new();
            for n in &names {
                let urls = remote_values(ctx, n, "url");
                let push = remote_values(ctx, n, "pushurl");
                if urls.len() > 1 || push.len() > 1 {
                    return Ok(None);
                }
                let fetch = urls.first().cloned().unwrap_or_default();
                let push = push.first().cloned().unwrap_or_else(|| fetch.clone());
                for (url, kind) in [(fetch, "fetch"), (push, "push")] {
                    out.extend_from_slice(n.as_bytes());
                    out.push(b'\t');
                    out.extend_from_slice(&url);
                    out.extend_from_slice(format!(" ({kind})\n").as_bytes());
                }
            }
            Ok(Some(Out::ok(out)))
        }
        [get, name] if get == "get-url" && !name.starts_with('-') => {
            if !names.iter().any(|n| n == name) {
                return Ok(Some(Out::fail(2, format!("error: No such remote '{name}'\n"))));
            }
            let urls = remote_values(ctx, name, "url");
            let Some(url) = urls.first() else {
                return Ok(None);
            };
            let mut out = url.to_vec();
            out.push(b'\n');
            Ok(Some(Out::ok(out)))
        }
        _ => Ok(None),
    }
}

/// A pathspec this layer can match by prefix: a literal path, `.`, or a
/// directory, relative to the work tree root.
pub(super) fn literal_spec(s: &str) -> Option<BString> {
    if s.starts_with(':') || s.starts_with('/') || s.contains(['*', '?', '[', '\\']) || s.split('/').any(|c| c == "..") {
        return None;
    }
    let trimmed = s.trim_start_matches("./").trim_end_matches('/');
    Some(if trimmed == "." { BString::default() } else { trimmed.into() })
}

pub(super) fn spec_matches(specs: &[BString], path: &BStr) -> bool {
    specs.is_empty()
        || specs.iter().any(|s| s.is_empty() || path == s.as_bstr() || (path.starts_with(s.as_slice()) && path.get(s.len()) == Some(&b'/')))
}

pub(crate) fn ls_files(ctx: &Ctx, args: &[String]) -> Result<Option<Out>> {
    if !ctx.at_top() {
        return Ok(None);
    }
    let mut others = false;
    let mut ignored = false;
    let mut exclude_standard = false;
    let mut unmerged = false;
    let mut z = false;
    let mut specs = Vec::new();
    let mut after_dashes = false;
    for a in args {
        if after_dashes || !a.starts_with('-') {
            match literal_spec(a) {
                Some(s) => specs.push(s),
                None => return Ok(None),
            }
            continue;
        }
        match a.as_str() {
            "--others" | "-o" => others = true,
            "--ignored" | "-i" => ignored = true,
            "--exclude-standard" => exclude_standard = true,
            "--unmerged" | "-u" => unmerged = true,
            "-z" => z = true,
            "--" => after_dashes = true,
            _ => return Ok(None),
        }
    }
    let quote = quote_path_config(&ctx.repo);
    let end = if z { 0u8 } else { b'\n' };
    let push_path = |out: &mut Vec<u8>, p: &[u8]| {
        if z {
            out.extend_from_slice(p);
        } else {
            out.extend_from_slice(&c_style(p, quote));
        }
        out.push(end);
    };

    let index = ctx.repo.index_or_empty()?;
    let mut out = Vec::new();
    if !others {
        if ignored || exclude_standard {
            return Ok(None);
        }
        for entry in index.entries() {
            let path = entry.path(&index);
            if !spec_matches(&specs, path) {
                continue;
            }
            let stage = entry.stage_raw();
            if unmerged {
                if stage == 0 {
                    continue;
                }
                out.extend_from_slice(format!("{:06o} {} {}\t", entry.mode.bits(), entry.id, stage).as_bytes());
            }
            push_path(&mut out, path);
        }
        return Ok(Some(Out::ok(out)));
    }
    if unmerged || !exclude_standard {
        return Ok(None);
    }

    let Some(paths) = others_list(ctx, &index, ignored)? else {
        return Ok(None);
    };
    for p in paths {
        if spec_matches(&specs, p.as_bstr()) {
            push_path(&mut out, &p);
        }
    }
    Ok(Some(Out::ok(out)))
}

/// Untracked (or, with [ignored], ignored) files, one per file, sorted; a
/// nested repository is listed as `dir/`. None when the walk meets something
/// git may list differently.
fn others_list(ctx: &Ctx, index: &gix::worktree::Index, ignored: bool) -> Result<Option<Vec<BString>>> {
    use gix::dir::entry::{Kind, Status};
    use gix::dir::walk::EmissionMode;

    struct Collect(Vec<(BString, Status, Option<Kind>)>);
    impl gix::dir::walk::Delegate for Collect {
        fn emit(&mut self, entry: gix::dir::EntryRef<'_>, _collapsed: Option<gix::dir::entry::Status>) -> gix::dir::walk::Action {
            if entry.property != Some(gix::dir::entry::Property::EmptyDirectory) {
                self.0.push((entry.rela_path.into_owned(), entry.status, entry.disk_kind));
            }
            std::ops::ControlFlow::Continue(())
        }
    }
    let mut options = ctx.repo.dirwalk_options()?.emit_untracked(EmissionMode::Matching).emit_empty_directories(false);
    if ignored {
        options = options.emit_ignored(Some(EmissionMode::Matching));
    }
    let mut collect = Collect(Vec::new());
    ctx.repo.dirwalk(index, Vec::<BString>::new(), &AtomicBool::new(false), options, &mut collect)?;

    let wanted = if ignored { Status::Ignored(gix::ignore::Kind::Expendable) } else { Status::Untracked };
    let mut out = Vec::new();
    for (path, status, kind) in collect.0 {
        let keep = match (status, wanted) {
            (Status::Ignored(_), Status::Ignored(_)) => true,
            (a, b) => a == b,
        };
        if !keep {
            continue;
        }
        match kind {
            Some(Kind::Repository) => {
                let mut p = path;
                p.push(b'/');
                out.push(p);
            }
            Some(Kind::Directory) => {
                // A collapsed directory: git lists the files inside it.
                if !walk_files(ctx, path.as_bstr(), &mut out)? {
                    return Ok(None);
                }
            }
            _ => out.push(path),
        }
    }
    out.sort();
    Ok(Some(out))
}

/// Every file under [rel], appended to [out]; false when it holds a nested
/// repository, which this layer leaves to git.
fn walk_files(ctx: &Ctx, rel: &BStr, out: &mut Vec<BString>) -> Result<bool> {
    let disk = ctx.top.join(gix::path::from_bstr(rel)?);
    let mut entries: Vec<_> = std::fs::read_dir(&disk)?.collect::<std::io::Result<_>>()?;
    entries.sort_by_key(|e| e.file_name());
    for e in entries {
        let name = gix::path::into_bstr(std::path::PathBuf::from(e.file_name()))?.into_owned();
        if name == ".git" {
            return Ok(false);
        }
        let mut child = BString::from(rel.to_vec());
        child.push(b'/');
        child.extend_from_slice(&name);
        let ty = e.file_type()?;
        if ty.is_dir() {
            if !walk_files(ctx, child.as_bstr(), out)? {
                return Ok(false);
            }
        } else {
            out.push(child);
        }
    }
    Ok(true)
}

pub(crate) fn check_ignore(ctx: &Ctx, args: &[String]) -> Result<Option<Out>> {
    if !ctx.at_top() {
        return Ok(None);
    }
    let mut quiet = false;
    let mut paths = Vec::new();
    let mut after_dashes = false;
    for a in args {
        if after_dashes || !a.starts_with('-') {
            paths.push(a.as_str());
            continue;
        }
        match a.as_str() {
            "-q" | "--quiet" => quiet = true,
            "--" => after_dashes = true,
            _ => return Ok(None),
        }
    }
    if paths.is_empty() || (quiet && paths.len() > 1) {
        return Ok(None);
    }
    let index = ctx.repo.index_or_empty()?;
    let mut stack = ctx.repo.excludes(&index, None, Default::default())?;
    let mut out = Vec::new();
    let mut any = false;
    for p in paths {
        let Some(rel) = literal_spec(p) else {
            return Ok(None);
        };
        if rel.is_empty() {
            return Ok(None);
        }
        // Tracked paths are not subject to ignore rules.
        if index.entry_by_path(rel.as_bstr()).is_some() {
            continue;
        }
        let disk = ctx.top.join(gix::path::from_bstr(rel.as_bstr())?);
        let mode = match std::fs::symlink_metadata(&disk) {
            Ok(m) if m.is_dir() => Some(gix::index::entry::Mode::DIR),
            Ok(m) if m.file_type().is_symlink() => Some(gix::index::entry::Mode::SYMLINK),
            Ok(_) => Some(gix::index::entry::Mode::FILE),
            Err(_) => None,
        };
        let platform = stack.at_entry(rel.as_bstr(), mode)?;
        if platform.is_excluded() {
            any = true;
            if !quiet {
                out.extend_from_slice(p.as_bytes());
                out.push(b'\n');
            }
        }
    }
    Ok(Some(if any { Out::ok(out) } else { Out { code: 1, stdout: out, stderr: String::new() } }))
}

/// Whether any `diff.<driver>.textconv` is configured: `git show` of a blob
/// then runs it, which this layer does not.
fn has_textconv(ctx: &Ctx) -> bool {
    let config = ctx.repo.config_snapshot();
    let Some(sections) = config.plumbing().sections_by_name("diff") else {
        return false;
    };
    let found = sections.into_iter().any(|s| s.header().subsection_name().is_some() && s.value("textconv").is_some());
    found
}

pub(crate) fn show(ctx: &Ctx, args: &[String]) -> Result<Option<Out>> {
    if args.iter().any(|a| a == "-s" || a == "--no-patch") {
        return super::log::show_no_patch(ctx, args);
    }
    let mut specs = Vec::new();
    for a in args {
        match a.as_str() {
            "--no-color" => {}
            s if s.starts_with('-') => return Ok(None),
            s => specs.push(s),
        }
    }
    let [spec] = specs.as_slice() else {
        return Ok(None);
    };
    // Only `rev:path` and `:stage:path` blobs, paths from the root.
    let Some((_, path)) = spec.rsplit_once(':') else {
        return Ok(None);
    };
    if path.is_empty() || path.starts_with("./") || path.starts_with("../") || has_textconv(ctx) {
        return Ok(None);
    }
    let Ok(id) = ctx.repo.rev_parse_single(*spec) else {
        return Ok(None);
    };
    let object = id.object()?;
    if object.kind != gix::object::Kind::Blob {
        return Ok(None);
    }
    Ok(Some(Out::ok(object.detach().data)))
}
