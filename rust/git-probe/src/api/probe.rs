//! In-process answers to the board's per-tick git probes, so a tick does not
//! spawn `git` once per checkout. Each function mirrors one CLI call exactly;
//! the caller falls back to the CLI on any error.

use anyhow::{anyhow, Result};

use crate::engine::*;

/// `git diff --numstat` summed over every file. Binary files count nothing.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct NumstatTotals {
    pub added: u32,
    pub deleted: u32,
    pub files: u32,
}

/// `git rev-list --count --left-right @{u}...HEAD`, or no upstream.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct AheadBehind {
    pub has_upstream: bool,
    pub ahead: u32,
    pub behind: u32,
}

/// Which `--untracked-files` the matching CLI call passes.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Untracked {
    /// `--untracked-files=all`.
    All,
    /// `--untracked-files=normal`: a wholly untracked directory is one entry.
    Normal,
    /// No flag, so git follows `status.showUntrackedFiles`.
    AsConfigured,
}

/// The exact stdout of `git status --porcelain=v1 -z` (with `--branch` when
/// [branch_header]) and the given [untracked] handling. Returns None when
/// [dir] is not inside a work tree.
pub fn status_porcelain(dir: String, untracked: Untracked, branch_header: bool) -> Result<Option<String>> {
    let Some(repo) = open(&dir)? else {
        return Ok(None);
    };
    let mut out = String::new();
    if branch_header {
        out.push_str("## ");
        out.push_str(&branch_header_line(&repo)?);
        out.push('\0');
    }
    let records = status_records(&repo, untracked)?;
    for r in records {
        out.push(r.x);
        out.push(r.y);
        out.push(' ');
        out.push_str(&r.path);
        out.push('\0');
        if let Some(orig) = r.orig {
            out.push_str(&orig);
            out.push('\0');
        }
    }
    Ok(Some(out))
}

/// Line totals of `git diff --numstat -M`.
///
/// Without [include_worktree] this is `base...head`: from the merge base of
/// the two to [head], commits only. With it, it is `git diff -M base` - the
/// tree at [base] against the working tree, and [head] is not used.
pub fn numstat(dir: String, base: String, head: String, include_worktree: bool) -> Result<NumstatTotals> {
    let repo = open(&dir)?.ok_or_else(|| anyhow!("not a git work tree: {dir}"))?;
    if include_worktree {
        let old_tree = repo.rev_parse_single(format!("{base}^{{tree}}").as_str())?.detach();
        let (mem_repo, new_tree, extra) = worktree_tree(&repo, old_tree)?;
        let mut totals = numstat_trees(&mem_repo, old_tree, new_tree)?;
        totals.added += extra;
        totals.deleted += extra;
        return Ok(totals);
    }
    let base_commit = peel_commit(&repo, &base)?;
    let head_commit = peel_commit(&repo, &head)?;
    let merge_base = repo.merge_base(base_commit, head_commit)?.ok_or_else(|| anyhow!("no merge base between {base} and {head}"))?.detach();
    let old_tree = repo.find_commit(merge_base)?.tree_id()?.detach();
    let new_tree = repo.find_commit(head_commit)?.tree_id()?.detach();
    numstat_trees(&repo, old_tree, new_tree)
}

/// Commits HEAD has that its upstream does not, and the other way round.
/// No upstream, or an upstream ref that does not exist, is `has_upstream:
/// false`, the same answer as the CLI's failing `@{u}`.
pub fn ahead_behind(dir: String) -> Result<AheadBehind> {
    let repo = open(&dir)?.ok_or_else(|| anyhow!("not a git work tree: {dir}"))?;
    let head = repo.head()?;
    let Some(name) = head.referent_name().map(|n| n.to_owned()) else {
        return Ok(AheadBehind { has_upstream: false, ahead: 0, behind: 0 });
    };
    let Some(head_id) = head.id() else {
        return Ok(AheadBehind { has_upstream: false, ahead: 0, behind: 0 });
    };
    let Some(Ok(tracking)) = repo.branch_remote_tracking_ref_name(name.as_ref(), gix::remote::Direction::Fetch) else {
        return Ok(AheadBehind { has_upstream: false, ahead: 0, behind: 0 });
    };
    let Some(mut upstream) = repo.try_find_reference(tracking.as_ref())? else {
        return Ok(AheadBehind { has_upstream: false, ahead: 0, behind: 0 });
    };
    let upstream_id = upstream.peel_to_id()?.detach();
    let (behind, ahead) = left_right_counts(&repo, upstream_id, head_id.detach())?;
    Ok(AheadBehind { has_upstream: true, ahead, behind })
}

/// `git merge-base --is-ancestor <ancestor> <descendant>` succeeding: false
/// when either side does not resolve, as git's exit status says.
pub fn is_ancestor(dir: String, ancestor: String, descendant: String) -> Result<bool> {
    let repo = open(&dir)?.ok_or_else(|| anyhow!("not a git work tree: {dir}"))?;
    let (Ok(a), Ok(d)) = (peel_commit(&repo, &ancestor), peel_commit(&repo, &descendant)) else {
        return Ok(false);
    };
    if a == d {
        return Ok(true);
    }
    Ok(repo.merge_base(a, d)?.map(|base| base.detach()) == Some(a))
}

/// `git rev-parse --path-format=absolute --git-common-dir`: the shared git
/// directory (the primary checkout's `.git` for a linked worktree), with
/// symlinks resolved. None when [dir] is not in a work tree.
pub fn common_dir(dir: String) -> Result<Option<String>> {
    let Some(repo) = open(&dir)? else {
        return Ok(None);
    };
    let path = gix::path::realpath(repo.common_dir())?;
    Ok(Some(path.to_string_lossy().replace('\\', "/")))
}

/// `git rev-parse --verify --quiet <spec>` succeeding with output.
pub fn rev_exists(dir: String, spec: String) -> Result<bool> {
    let repo = open(&dir)?.ok_or_else(|| anyhow!("not a git work tree: {dir}"))?;
    Ok(repo.rev_parse_single(spec.as_str()).is_ok())
}

/// One-shot checkout summary that opens `gix::Repository` once, reusing
/// upstream ahead/behind and resolving base OIDs in-process.
#[derive(Debug, Clone)]
pub struct CheckoutSummary {
    pub branch: Option<String>,
    pub has_upstream: bool,
    pub ahead: u32,
    pub behind: u32,
    pub changed: usize,
    pub head_oid: Option<String>,
    pub diff_base_oid: Option<String>,
    pub base_head_oid: Option<String>,
}

/// Line totals and commits behind base, computed in-process from resolved OIDs.
#[derive(Debug, Clone, Copy, Default)]
pub struct BaseMetrics {
    pub added: u32,
    pub deleted: u32,
    pub behind_base: u32,
}

/// Opens [dir] once and reads its branch, upstream distance, changed-file
/// count, HEAD OID, and (when a worktree base is given) diff/base commit OIDs.
pub fn checkout_summary(dir: String, base_branch: Option<String>, base_commit: Option<String>, local_base: bool) -> Result<Option<CheckoutSummary>> {
    let Some(repo) = open(&dir)? else {
        return Ok(None);
    };
    let head = repo.head()?;
    let (branch, head_id, has_upstream, ahead, behind) = match &head.kind {
        gix::head::Kind::Detached { target, .. } => (None, Some(*target), false, 0, 0),
        gix::head::Kind::Unborn(name) => (Some(name.shorten().to_string()), None, false, 0, 0),
        gix::head::Kind::Symbolic(r) => {
            let name = r.name.clone();
            let branch_name = Some(name.shorten().to_string());
            let head_id = head.id().map(|i| i.detach());
            let (has_upstream, ahead, behind) = match (head_id, repo.branch_remote_tracking_ref_name(name.as_ref(), gix::remote::Direction::Fetch)) {
                (Some(hid), Some(Ok(tracking))) => match repo.try_find_reference(tracking.as_ref())? {
                    Some(mut upstream) => {
                        let upstream_id = upstream.peel_to_id()?.detach();
                        let (behind, ahead) = left_right_counts(&repo, upstream_id, hid)?;
                        (true, ahead, behind)
                    }
                    None => (false, 0, 0),
                },
                _ => (false, 0, 0),
            };
            (branch_name, head_id, has_upstream, ahead, behind)
        }
    };
    let changed = status_records(&repo, Untracked::Normal)?.len();
    let head_oid = head_id.map(|id| id.to_string());

    let diff_base_oid = if let Some(target) = base_branch.as_deref() {
        let remote = format!("origin/{target}");
        let picked = if local_base {
            peel_commit(&repo, target).or_else(|_| peel_commit(&repo, &remote))
        } else {
            peel_commit(&repo, &remote).or_else(|_| peel_commit(&repo, target))
        };
        picked.ok().or_else(|| base_commit.as_deref().and_then(|c| peel_commit(&repo, c).ok())).map(|id| id.to_string())
    } else {
        base_commit.as_deref().and_then(|c| peel_commit(&repo, c).ok()).map(|id| id.to_string())
    };

    let base_head_oid = base_branch.as_deref().and_then(|b| peel_commit(&repo, b).ok()).map(|id| id.to_string());

    Ok(Some(CheckoutSummary { branch, has_upstream, ahead, behind, changed, head_oid, diff_base_oid, base_head_oid }))
}

/// Computes `numstat` (`diff_base...head`) and `rev-list --count head..base`
/// in-process from already-resolved OIDs.
pub fn base_metrics(dir: String, head_oid: String, diff_base_oid: Option<String>, base_head_oid: Option<String>) -> Result<BaseMetrics> {
    let repo = open(&dir)?.ok_or_else(|| anyhow!("not a git work tree: {dir}"))?;
    let head_id: gix::ObjectId = head_oid.parse()?;
    let (added, deleted) = match diff_base_oid.as_deref().and_then(|s| s.parse::<gix::ObjectId>().ok()) {
        Some(base_id) if base_id != head_id => {
            if let Some(mb) = repo.merge_base(base_id, head_id)? {
                let old_tree = repo.find_commit(mb.detach())?.tree_id()?.detach();
                let new_tree = repo.find_commit(head_id)?.tree_id()?.detach();
                let totals = numstat_trees(&repo, old_tree, new_tree)?;
                (totals.added, totals.deleted)
            } else {
                (0, 0)
            }
        }
        _ => (0, 0),
    };
    let behind_base = match base_head_oid.as_deref().and_then(|s| s.parse::<gix::ObjectId>().ok()) {
        Some(base_id) if base_id != head_id => left_right_counts(&repo, base_id, head_id)?.0,
        _ => 0,
    };
    Ok(BaseMetrics { added, deleted, behind_base })
}
