//! `git status` in its porcelain v1 and short forms.

use anyhow::Result;
use gix::bstr::ByteSlice;
use gix::status::UntrackedFiles;

use super::quote::status_style;
use super::{quote_path_config, Ctx, Out};
use crate::engine::{branch_header_line, configured_untracked, status_records_with};

pub(crate) fn status(ctx: &Ctx, args: &[String]) -> Result<Option<Out>> {
    let mut porcelain = false;
    let mut short = false;
    let mut z = false;
    let mut branch = false;
    let mut untracked: Option<UntrackedFiles> = None;
    for a in args {
        let mode = |m: &str| match m {
            "" | "all" => Some(UntrackedFiles::Files),
            "normal" => Some(UntrackedFiles::Collapsed),
            "no" => Some(UntrackedFiles::None),
            _ => None,
        };
        match a.as_str() {
            "--porcelain" | "--porcelain=v1" => porcelain = true,
            "--short" | "-s" => short = true,
            "-z" => z = true,
            "--branch" | "-b" => branch = true,
            "--untracked-files" => untracked = Some(UntrackedFiles::Files),
            s if s.starts_with("--untracked-files=") => match mode(&s["--untracked-files=".len()..]) {
                Some(m) => untracked = Some(m),
                None => return Ok(None),
            },
            s if s.starts_with("-u") => match mode(&s[2..]) {
                Some(m) => untracked = Some(m),
                None => return Ok(None),
            },
            _ => return Ok(None),
        }
    }
    if z && !short {
        porcelain = true;
    }
    if porcelain == short {
        return Ok(None);
    }
    let config = ctx.repo.config_snapshot();
    if short {
        // Short paths are relative to the caller and may be coloured.
        if !ctx.at_top() {
            return Ok(None);
        }
        for key in ["color.status", "color.ui"] {
            if config.string(key).is_some_and(|v| v.to_str_lossy().eq_ignore_ascii_case("always")) {
                return Ok(None);
            }
        }
    }
    if !branch && config.boolean("status.branch") == Some(true) {
        return Ok(None);
    }
    drop(config);

    let untracked = untracked.unwrap_or_else(|| configured_untracked(&ctx.repo));
    let records = status_records_with(&ctx.repo, untracked)?;
    let quote = quote_path_config(&ctx.repo);
    let end = if z { b'\0' } else { b'\n' };
    let mut out = Vec::new();
    if branch {
        out.extend_from_slice(b"## ");
        out.extend_from_slice(branch_header_line(&ctx.repo)?.as_bytes());
        out.push(end);
    }
    for r in records {
        out.push(r.x as u8);
        out.push(r.y as u8);
        out.push(b' ');
        if z {
            out.extend_from_slice(r.path.as_bytes());
            out.push(0);
            if let Some(orig) = r.orig {
                out.extend_from_slice(orig.as_bytes());
                out.push(0);
            }
        } else {
            if let Some(orig) = r.orig {
                out.extend_from_slice(&status_style(orig.as_bytes(), quote));
                out.extend_from_slice(b" -> ");
            }
            out.extend_from_slice(&status_style(r.path.as_bytes(), quote));
            out.push(b'\n');
        }
    }
    Ok(Some(Out::ok(out)))
}
