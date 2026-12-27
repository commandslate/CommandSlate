// A land (`thread land`, cs_land_*): threads' branches brought into a base
// branch as one, in every repo they changed, through `crate::land`. The
// branches are merged into an integration worktree (`land/<id>`) under the
// worktrees root; the base moves only once every repo is clean, and only on
// the operator's yes (a confirm card) unless the operator typed it.

use std::path::{Path, PathBuf};

use serde_json::{json, Value};

use crate::land::{self, Move, Source, Step};
use crate::release::{self, Profile};
use crate::worktrees::git;

/// Where a land is.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Status {
    /// Only predicted (cs_land_plan): nothing was cut or merged.
    Planned,
    /// Cutting the worktrees and merging.
    Integrating,
    /// A branch conflicted; the land waits for skip, retry or abort.
    Conflicted,
    /// Every repo merged clean; waiting on the operator's confirm.
    Confirming,
    /// The bases moved (and any tags were made).
    Landed,
    /// Landed; the release's outward step waits on the operator or runs.
    Publishing,
    /// Landed, tagged and published.
    Released,
    /// Pull or merge requests opened instead of landing.
    Requested,
    /// The operator said no, or did not answer.
    Declined,
    /// Abandoned; the integration worktrees are gone.
    Aborted,
    /// Landed, then put back.
    Undone,
    /// Something failed; [Land::message] says what.
    Failed,
}

impl Status {
    pub(super) fn wire(self) -> &'static str {
        match self {
            Status::Planned => "planned",
            Status::Integrating => "integrating",
            Status::Conflicted => "conflicted",
            Status::Confirming => "confirming",
            Status::Landed => "landed",
            Status::Publishing => "publishing",
            Status::Released => "released",
            Status::Requested => "requested",
            Status::Declined => "declined",
            Status::Aborted => "aborted",
            Status::Undone => "undone",
            Status::Failed => "failed",
        }
    }

    /// Still moving on its own: a wait waits these out.
    pub(super) fn busy(self) -> bool {
        matches!(self, Status::Integrating | Status::Confirming | Status::Publishing)
    }
}

/// One repo of a land.
#[derive(Clone, Debug)]
pub(super) struct RepoLand {
    pub repo: String,
    /// The repo's main checkout.
    pub dir: String,
    pub base: String,
    pub sources: Vec<Source>,
    /// Each source's step, in order, once integrated (or predicted).
    pub steps: Vec<Step>,
    /// The base's commit the land moves from, once cut.
    pub from: Option<String>,
    /// The integration tip, once clean (with the release commit, if any).
    pub to: Option<String>,
    /// The repo's release profile, as the base says it.
    pub profile: Option<Profile>,
    /// The released version and tag, once prepared.
    pub version: Option<String>,
    pub tag: Option<String>,
    /// The tag was made, locally.
    pub tagged: bool,
    /// Its publish steps ran.
    pub published: bool,
    /// What the release did not do here, and why.
    pub note: String,
    /// A request's head branch, and its URL once opened.
    pub head: Option<String>,
    pub url: Option<String>,
}

impl RepoLand {
    pub(super) fn new(repo: String, dir: String, base: String, sources: Vec<Source>) -> RepoLand {
        RepoLand {
            repo,
            dir,
            base,
            sources,
            steps: Vec::new(),
            from: None,
            to: None,
            profile: None,
            version: None,
            tag: None,
            tagged: false,
            published: false,
            note: String::new(),
            head: None,
            url: None,
        }
    }
}

#[derive(Clone, Debug)]
pub(super) struct Land {
    pub id: String,
    pub workspace_dir: String,
    pub workspace: PathBuf,
    /// Who asked, as the confirm names them.
    pub by: String,
    /// The operator typed it: no confirm to merge (publishing always asks).
    pub operator: bool,
    /// Release as well as land: prepare, tag and publish per repo profile.
    pub release: bool,
    /// The bases moved; only undo goes back from here.
    pub landed: bool,
    /// Open pull or merge requests instead of moving the bases.
    pub request: Option<RequestAsk>,
    pub status: Status,
    pub repos: Vec<RepoLand>,
    /// Thread ids left out by skip.
    pub skipped: Vec<String>,
    pub message: String,
    /// Where the integration worktrees go.
    pub root: PathBuf,
    /// ship1: the thread on Auto-push whose operator asked for this request
    /// in its own chat: it opens with no card, and the apps are told.
    pub unasked: Option<String>,
}

/// What a request land opens.
#[derive(Clone, Debug, Default)]
pub(super) struct RequestAsk {
    pub title: String,
    pub body: String,
    pub draft: bool,
    /// One thread: its own branch is the head, not an integration branch.
    pub direct: bool,
}

impl Land {
    pub(super) fn branch(&self) -> String {
        format!("land/{}", self.id)
    }

    fn worktree(&self, repo: &str) -> PathBuf {
        self.root.join(format!("land-{}", self.id)).join(repo)
    }

    fn live_sources(&self, r: &RepoLand) -> Vec<Source> {
        r.sources.iter().filter(|s| !self.skipped.contains(&s.thread_id)).cloned().collect()
    }

    /// The moves [settle] makes, once every repo is clean.
    pub(super) fn moves(&self) -> Vec<Move> {
        self.repos
            .iter()
            .filter_map(|r| {
                let (from, to) = (r.from.clone()?, r.to.clone()?);
                (from != to).then(|| Move { repo: r.repo.clone(), dir: r.dir.clone(), base: r.base.clone(), from, to })
            })
            .collect()
    }

    /// Removes the integration worktrees and branches.
    pub(super) fn discard(&self) {
        for r in &self.repos {
            land::discard(&r.dir, &self.worktree(&r.repo), &self.branch());
        }
        let _ = std::fs::remove_dir(self.root.join(format!("land-{}", self.id)));
    }

    /// Cuts each repo's integration worktree and merges its branches,
    /// stopping the land at the first conflict. Starts afresh each time.
    pub(super) fn integrate(&mut self) {
        self.discard();
        if self.request.as_ref().is_some_and(|r| r.direct) {
            // The thread's own branch is the head: nothing to merge here.
            for r in &mut self.repos {
                let tip = r.sources.first().and_then(|s| land::sha(&r.dir, &format!("refs/heads/{}", s.branch)));
                let ahead = |tip: &str| {
                    git(&r.dir, &["rev-list", "--count", &format!("refs/heads/{}..{tip}", r.base)], None).out().parse::<i64>().unwrap_or(0)
                };
                r.steps = vec![match &tip {
                    Some(t) if ahead(t) > 0 => Step::Merged { commits: ahead(t) },
                    Some(_) => Step::Nothing,
                    None => Step::Missing,
                }];
                r.from = land::sha(&r.dir, &format!("refs/heads/{}", r.base));
                r.to = tip;
                r.head = r.sources.first().map(|s| s.branch.clone());
            }
            self.status = Status::Confirming;
            self.message = "Ready to open.".into();
            return;
        }
        for i in 0..self.repos.len() {
            let sources = self.live_sources(&self.repos[i]);
            let (dir, base, repo) = (self.repos[i].dir.clone(), self.repos[i].base.clone(), self.repos[i].repo.clone());
            let wt = self.worktree(&repo);
            if let Some(parent) = wt.parent() {
                let _ = std::fs::create_dir_all(parent);
            }
            let from = match land::cut(&dir, &base, &self.branch(), &wt) {
                Ok(at) => at,
                Err(why) => {
                    self.status = Status::Failed;
                    self.message = why;
                    return;
                }
            };
            let steps = match land::integrate(&wt.to_string_lossy(), &sources) {
                Ok(steps) => steps,
                Err(why) => {
                    self.status = Status::Failed;
                    self.message = why;
                    return;
                }
            };
            let r = &mut self.repos[i];
            r.from = Some(from);
            // Steps line up with the live sources; skipped ones read as nothing.
            let mut by_thread = sources.iter().zip(steps.iter());
            let mut aligned = Vec::new();
            let mut conflict = None;
            for s in &r.sources {
                if self.skipped.contains(&s.thread_id) {
                    aligned.push(Step::Nothing);
                    continue;
                }
                match by_thread.next() {
                    Some((src, step)) => {
                        if let Step::Conflict { files } = step {
                            conflict = Some((src.clone(), files.clone()));
                        }
                        aligned.push(step.clone());
                    }
                    // Not reached: stopped at a conflict before it, so it reads as pending.
                    None => break,
                }
            }
            r.steps = aligned;
            if let Some((src, files)) = conflict {
                self.status = Status::Conflicted;
                self.message = format!(
                    "In {repo}, {} (\"{}\", {}) conflicts with what is merged before it, in {}. Skip it, send it to that thread to resolve and retry, or abort.",
                    src.branch,
                    src.title,
                    src.thread_id,
                    files.join(", ")
                );
                return;
            }
            r.to = land::sha(&wt.to_string_lossy(), "HEAD");
        }
        if self.request.is_some() {
            // The host's CI checks a request; its head is cut from the tip at open.
            self.status = Status::Confirming;
            self.message = "Every repo merged clean.".into();
            return;
        }
        if let Err(why) = self.checks_and_prepare() {
            self.status = Status::Failed;
            self.message = why;
            return;
        }
        self.status = Status::Confirming;
        self.message = if self.moves().is_empty() {
            "Every repo's base already has these branches; nothing to land.".into()
        } else {
            "Every repo merged clean.".into()
        };
    }

    /// Each repo's profile, read from its base; its checks where the land
    /// moves it (or releases); and, for a release, its prepare steps
    /// committed on the integration branch, with the version and tag.
    fn checks_and_prepare(&mut self) -> Result<(), String> {
        for i in 0..self.repos.len() {
            let wt = self.worktree(&self.repos[i].repo);
            let w = wt.to_string_lossy().to_string();
            let workspace = self.workspace.clone();
            let r = &mut self.repos[i];
            r.profile = release::profile(&r.dir, &r.base, &r.repo, &workspace)?;
            let Some(p) = r.profile.clone() else {
                if self.release {
                    r.note = format!("No release defined ({}); merged only.", release::FILE);
                }
                continue;
            };
            if (r.from != r.to || self.release) && !p.checks.is_empty() {
                release::run_all(&wt, &p.checks).map_err(|why| {
                    format!("Checks failed in {}, so nothing moved. Fix it on the thread's branch and retry, or abort. {why}", r.repo)
                })?;
            }
            if !self.release {
                continue;
            }
            if !p.releases() {
                r.note = "Its release profile has checks only; merged only.".into();
                continue;
            }
            release::run_all(&wt, &p.prepare)
                .map_err(|why| format!("Preparing the release failed in {}, so nothing moved. Fix the profile and retry, or abort. {why}", r.repo))?;
            r.version = match &p.version_from {
                Some(from) => Some(release::version(&wt, from)?),
                None => None,
            };
            r.tag = p.tag.as_ref().map(|t| release::fill(t, r.version.as_deref(), None, &r.base));
            if let Some(tag) = &r.tag {
                if land::sha(&r.dir, &format!("refs/tags/{tag}")).is_some() {
                    return Err(format!("Tag {tag} already exists in {}; bump the version or change the tag, then retry.", r.repo));
                }
            }
            if !git(&w, &["status", "--porcelain"], None).out().is_empty() {
                let message = format!("Release {}", r.tag.clone().or(r.version.clone()).unwrap_or_else(|| "prepared".into()));
                for args in [vec!["add", "-A"], vec!["commit", "-q", "-m", message.as_str()]] {
                    let run = git(&w, &args, None);
                    if !run.ok {
                        return Err(format!("Committing the release in {} failed: {}", r.repo, run.stderr.trim()));
                    }
                }
            }
            r.to = land::sha(&w, "HEAD");
        }
        Ok(())
    }

    /// Makes each prepared tag on its landed commit, locally.
    pub(super) fn tag_all(&mut self) -> Result<(), String> {
        for r in &mut self.repos {
            let (Some(tag), Some(to)) = (r.tag.clone(), r.to.clone()) else { continue };
            if r.tagged {
                continue;
            }
            let run = git(&r.dir, &["tag", "-a", &tag, &to, "-m", &format!("Release {tag}")], None);
            if !run.ok {
                return Err(format!("Tagging {tag} in {} failed: {}", r.repo, run.stderr.trim()));
            }
            r.tagged = true;
        }
        Ok(())
    }

    /// Deletes the tags [tag_all] made (undo).
    pub(super) fn untag_all(&mut self) {
        for r in &mut self.repos {
            if let (true, Some(tag)) = (r.tagged, &r.tag) {
                let _ = git(&r.dir, &["tag", "-d", tag], None);
                r.tagged = false;
            }
        }
    }

    /// Each repo's publish commands still to run, filled in: (index, commands).
    pub(super) fn publish_steps(&self) -> Vec<(usize, Vec<String>)> {
        if !self.release || !self.landed {
            return Vec::new();
        }
        self.repos
            .iter()
            .enumerate()
            .filter(|(_, r)| !r.published && r.to.is_some())
            .filter_map(|(i, r)| {
                let p = r.profile.as_ref().filter(|p| !p.publish.is_empty())?;
                Some((i, p.publish.iter().map(|c| release::fill(c, r.version.as_deref(), r.tag.as_deref(), &r.base)).collect()))
            })
            .collect()
    }

    /// Runs the publish steps, each repo's in a clean detached checkout of
    /// its landed commit. Only after the operator's yes.
    pub(super) fn publish(&mut self) -> Result<(), String> {
        let home = self.root.join(format!("release-{}", self.id));
        for (i, commands) in self.publish_steps() {
            let (dir, to, repo) = (self.repos[i].dir.clone(), self.repos[i].to.clone().unwrap_or_default(), self.repos[i].repo.clone());
            let path = home.join(&repo);
            let p = path.to_string_lossy().to_string();
            let _ = std::fs::create_dir_all(&home);
            let _ = git(&dir, &["worktree", "remove", "--force", &p], None);
            let cut = git(&dir, &["worktree", "add", "--detach", &p, &to], None);
            if !cut.ok {
                return Err(format!("Could not check out {repo}'s landed commit to publish it: {}", cut.stderr.trim()));
            }
            let ran = release::run_all(&path, &commands);
            let _ = git(&dir, &["worktree", "remove", "--force", &p], None);
            ran.map_err(|why| format!("Publishing {repo} failed: {why}"))?;
            self.repos[i].published = true;
        }
        let _ = std::fs::remove_dir(&home);
        Ok(())
    }

    /// The head branch a group request is pushed as.
    pub(super) fn request_branch(&self) -> String {
        let title = self.request.as_ref().map(|r| r.title.as_str()).unwrap_or_default();
        let mut slug: String = title.to_lowercase().chars().map(|c| if c.is_ascii_alphanumeric() { c } else { '-' }).collect();
        while slug.contains("--") {
            slug = slug.replace("--", "-");
        }
        let slug: String = slug.trim_matches('-').chars().take(40).collect();
        let slug = slug.trim_end_matches('-');
        if slug.is_empty() {
            format!("cs/{}", self.id)
        } else {
            format!("cs/{slug}-{}", self.id)
        }
    }

    /// The repos a request opens in: (index, head, base). A repo whose head
    /// adds nothing to its base is left out.
    pub(super) fn request_repos(&self) -> Vec<(usize, String, String)> {
        let direct = self.request.as_ref().is_some_and(|r| r.direct);
        self.repos
            .iter()
            .enumerate()
            .filter(|(_, r)| r.to.is_some() && r.to != r.from && r.url.is_none())
            .filter(|(_, r)| {
                !direct
                    || r.to.as_ref().zip(r.from.as_ref()).is_none_or(|(to, from)| !git(&r.dir, &["merge-base", "--is-ancestor", to, from], None).ok)
            })
            .map(|(i, r)| (i, r.head.clone().unwrap_or_else(|| self.request_branch()), r.base.clone()))
            .collect()
    }

    /// Cuts each group request's head branch at its integration tip (the
    /// integration worktree goes), then opens a request per repo through
    /// `ship::open_request`, which pushes the head and never the base.
    pub(super) fn open_requests(&mut self) -> Result<(), String> {
        let Some(ask) = self.request.clone() else { return Ok(()) };
        let repos = self.request_repos();
        if !ask.direct {
            for (i, head, _) in &repos {
                let r = &self.repos[*i];
                if land::sha(&r.dir, &format!("refs/heads/{head}")).is_none() {
                    let to = r.to.clone().unwrap_or_default();
                    let cut = git(&r.dir, &["branch", head, &to], None);
                    if !cut.ok {
                        return Err(format!("Could not make branch {head} in {}: {}", r.repo, cut.stderr.trim()));
                    }
                }
                self.repos[*i].head = Some(head.clone());
            }
            self.discard();
        }
        let threads: Vec<String> = self
            .repos
            .iter()
            .flat_map(|r| r.sources.iter())
            .filter(|s| !self.skipped.contains(&s.thread_id))
            .map(|s| format!("{} ({})", s.title, s.thread_id))
            .collect::<std::collections::BTreeSet<_>>()
            .into_iter()
            .collect();
        let mut failures = Vec::new();
        for (i, head, base) in &repos {
            let siblings: Vec<String> =
                repos.iter().filter(|(j, ..)| j != i).map(|(j, h, b)| format!("{} ({h} into {b})", self.repos[*j].repo)).collect();
            let mut body = ask.body.trim().to_string();
            if !body.is_empty() {
                body.push_str("\n\n---\n");
            }
            body.push_str(&format!("Opened from CommandSlate for {}.", threads.join(", ")));
            if !siblings.is_empty() {
                body.push_str(&format!(" Goes with the requests in {}.", siblings.join(", ")));
            }
            let mut m = serde_json::Map::new();
            m.insert("title".into(), ask.title.clone().into());
            m.insert("body".into(), body.trim().to_string().into());
            m.insert("draft".into(), ask.draft.into());
            let r = &self.repos[*i];
            let shipped = crate::ship::open_request(&r.dir, head, base, &m);
            if shipped.ok {
                self.repos[*i].url = shipped.url.clone().or(Some(String::new()));
                self.repos[*i].note = shipped.message;
            } else {
                failures.push(format!("{}: {}", r.repo, shipped.message));
                self.repos[*i].note = shipped.message;
            }
        }
        if failures.is_empty() {
            Ok(())
        } else {
            Err(failures.join("; "))
        }
    }

    /// The thread [id]'s instruction to resolve its conflict: merge the
    /// integration branch into its own and commit.
    pub(super) fn hand_off(&self, thread_id: &str) -> Option<String> {
        let (r, files) = self.repos.iter().find_map(|r| {
            r.sources.iter().zip(&r.steps).find_map(|(s, step)| match step {
                Step::Conflict { files } if s.thread_id == thread_id => Some((r, files.clone())),
                _ => None,
            })
        })?;
        let branch = r.sources.iter().find(|s| s.thread_id == thread_id)?.branch.clone();
        Some(format!(
            "[board] Landing into {base} conflicts in {repo}: your branch {branch} and the branches landed before it both change {files}. In your {repo} worktree, run `git merge {land}` ({base} with those branches), resolve each conflict keeping both sides' intent, build, test and commit. Then say you are done; the land is retried from scratch.",
            base = r.base,
            repo = r.repo,
            files = files.join(", "),
            land = self.branch(),
        ))
    }

    pub(super) fn view(&self) -> Value {
        let repos: Vec<Value> = self
            .repos
            .iter()
            .map(|r| {
                let steps: Vec<Value> = r
                    .sources
                    .iter()
                    .enumerate()
                    .map(|(i, s)| {
                        let step = r.steps.get(i);
                        let mut v = json!({"threadId": s.thread_id, "title": s.title, "branch": s.branch,
                            "step": if self.skipped.contains(&s.thread_id) { "skipped" } else { step.map_or("pending", Step::wire) }});
                        match step {
                            Some(Step::Merged { commits }) => v["commits"] = (*commits).into(),
                            Some(Step::Conflict { files }) => v["files"] = json!(files),
                            _ => {}
                        }
                        v
                    })
                    .collect();
                json!({"repo": r.repo, "base": r.base, "from": r.from, "to": r.to, "branches": steps,
                    "release": r.profile.as_ref().map(Profile::wire), "version": r.version, "tag": r.tag,
                    "tagged": r.tagged, "published": r.published, "note": r.note, "head": r.head, "url": r.url})
            })
            .collect();
        // Not `status`: an MCP answer's `status` is how the call went.
        json!({"landId": self.id, "landStatus": self.status.wire(), "message": self.message, "integrationBranch": self.branch(),
            "release": self.release, "landed": self.landed, "request": self.request.is_some(), "repos": repos})
    }

    pub(super) fn text(&self) -> String {
        let mut out = format!("Land {} ({}): {}\n", self.id, self.status.wire(), self.message);
        for r in &self.repos {
            out.push_str(&format!("{} into {}:\n", r.repo, r.base));
            for (i, s) in r.sources.iter().enumerate() {
                let step = if self.skipped.contains(&s.thread_id) {
                    "skipped".to_string()
                } else {
                    match r.steps.get(i) {
                        Some(Step::Merged { commits }) if self.request.as_ref().is_some_and(|q| q.direct) => {
                            format!("{commits} commit(s) ahead of {}", r.base)
                        }
                        Some(Step::Merged { commits }) => format!("merged, {commits} commit(s)"),
                        Some(Step::Conflict { files }) => format!("CONFLICT in {}", files.join(", ")),
                        Some(step) => step.wire().to_string(),
                        None => "pending".into(),
                    }
                };
                out.push_str(&format!("  {} ({}, {}): {step}\n", s.branch, s.title, s.thread_id));
            }
            match &r.profile {
                Some(p) => {
                    let mut parts = Vec::new();
                    if !p.checks.is_empty() {
                        parts.push(format!("checks {}", p.checks.join(" && ")));
                    }
                    if self.release {
                        if !p.prepare.is_empty() {
                            parts.push(format!("prepare {}", p.prepare.join(" && ")));
                        }
                        if let Some(tag) = r.tag.as_ref().or(p.tag.as_ref()) {
                            parts.push(format!("tag {tag}{}", if r.tagged { " (made)" } else { "" }));
                        }
                        if !p.publish.is_empty() {
                            parts.push(format!("publish {}{}", p.publish.join(" && "), if r.published { " (done)" } else { "" }));
                        }
                    }
                    out.push_str(&format!(
                        "  release profile ({}): {}\n",
                        p.source,
                        if parts.is_empty() { "nothing to run".into() } else { parts.join("; ") }
                    ));
                }
                None if self.release => out.push_str(&format!("  no release defined ({})\n", release::FILE)),
                None => {}
            }
            if let Some(head) = r.head.as_ref().filter(|_| self.request.is_some()) {
                out.push_str(&format!("  request: {head} into {}{}\n", r.base, r.url.as_ref().map_or(String::new(), |u| format!(": {u}"))));
            }
            if !r.note.is_empty() && (r.profile.is_some() || self.request.is_some()) {
                out.push_str(&format!("  {}\n", r.note));
            }
        }
        out.trim_end().to_string()
    }
}

/// The repos and branches a land of [records] brings, in order: each
/// record's worktree in each repo, the first record's base winning (a
/// coordinator first, so its sub-threads' bases, its own branch, are not
/// taken for the target). [into] names the base for every repo instead.
pub(super) fn gather(records: &[&Value], into: Option<&str>) -> Result<Vec<RepoLand>, String> {
    let mut repos: Vec<RepoLand> = Vec::new();
    let branches: Vec<String> = records.iter().flat_map(|r| crate::link_thread_work::worktrees_of(r).into_iter().map(|w| w.branch)).collect();
    for record in records {
        let id = record.get("id").and_then(Value::as_str).unwrap_or_default().to_string();
        let title = record.get("title").and_then(Value::as_str).unwrap_or_default().to_string();
        for w in crate::link_thread_work::worktrees_of(record) {
            let dir = crate::worktrees::spelt_on_disk(&w.dir);
            let repo = Path::new(&dir).file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
            let source = Source { thread_id: id.clone(), title: title.clone(), branch: w.branch.clone() };
            let own_base = w.base_branch.clone().filter(|b| !branches.contains(b));
            match repos.iter_mut().find(|r| r.dir == dir) {
                Some(r) => {
                    if !r.sources.iter().any(|s| s.branch == source.branch) {
                        r.sources.push(source);
                    }
                    if r.base.is_empty() {
                        r.base = own_base.unwrap_or_default();
                    }
                }
                None => repos.push(RepoLand::new(repo, dir, into.map(String::from).or(own_base).unwrap_or_default(), vec![source])),
            }
        }
    }
    if repos.is_empty() {
        return Err("Those threads have no branches of their own to land (no worktrees).".into());
    }
    for r in &mut repos {
        if r.base.is_empty() {
            if land::sha(&r.dir, "refs/heads/main").is_some() {
                r.base = "main".into();
            } else if land::sha(&r.dir, "refs/heads/master").is_some() {
                r.base = "master".into();
            } else {
                return Err(format!("No base branch is known for {}; name it with into.", r.repo));
            }
        }
    }
    Ok(repos)
}

/// A request opens from one thread's own worktree branch, never a branch
/// made for it, so its head carries the name the thread and the deck's
/// request tracking know it by. For a coordinator [lead], keeps only its own
/// branch in each repo, once every sub-thread's branch there is merged into
/// it; refuses while one is not, or where a sub-thread has a repo the lead
/// has no branch in.
pub(super) fn keep_lead_branch(repos: &mut [RepoLand], lead: &str) -> Result<(), String> {
    for r in repos.iter_mut() {
        let Some(own) = r.sources.iter().find(|s| s.thread_id == lead).cloned() else {
            let other = r.sources.first().map(|s| s.title.clone()).unwrap_or_default();
            return Err(format!(
                "\"{other}\" has a branch in {} and the orchestrator does not, so no request can open from the orchestrator's own branch there. Add {} to the orchestrator's thread first.",
                r.repo, r.repo
            ));
        };
        let waiting: Vec<String> = r
            .sources
            .iter()
            .filter(|s| s.thread_id != lead)
            .filter(|s| {
                !git(&r.dir, &["merge-base", "--is-ancestor", &format!("refs/heads/{}", s.branch), &format!("refs/heads/{}", own.branch)], None).ok
            })
            .map(|s| format!("{} (\"{}\")", s.branch, s.title))
            .collect();
        if !waiting.is_empty() {
            return Err(format!(
                "In {}, {} {} not merged into {} yet. A request opens from the orchestrator's own branch, so merge them in first (`slatectl thread land plan` merges finished work), then open it again.",
                r.repo,
                waiting.join(", "),
                if waiting.len() == 1 { "is" } else { "are" },
                own.branch
            ));
        }
        r.sources = vec![own];
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sh(dir: &str, args: &[&str]) {
        let r = git(dir, args, None);
        assert!(r.ok, "git {args:?}: {}", r.stderr);
    }

    /// A repo on main, a coordinator branch `lead` and a sub-thread branch
    /// `part` cut from it with one commit of its own.
    fn group_repo(name: &str) -> String {
        let root = std::env::temp_dir().join(format!("cs-lands-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(&root).unwrap();
        let d = root.to_string_lossy().into_owned();
        sh(&d, &["init", "-q", "-b", "main"]);
        sh(&d, &["config", "user.email", "t@example.com"]);
        sh(&d, &["config", "user.name", "T"]);
        std::fs::write(root.join("a.txt"), "one\n").unwrap();
        sh(&d, &["add", "."]);
        sh(&d, &["commit", "-qm", "init"]);
        sh(&d, &["branch", "lead"]);
        sh(&d, &["checkout", "-q", "-b", "part", "lead"]);
        std::fs::write(root.join("b.txt"), "part\n").unwrap();
        sh(&d, &["add", "."]);
        sh(&d, &["commit", "-qm", "part"]);
        sh(&d, &["checkout", "-q", "main"]);
        d
    }

    fn sources() -> Vec<Source> {
        vec![
            Source { thread_id: "t-lead".into(), title: "Lead".into(), branch: "lead".into() },
            Source { thread_id: "t-part".into(), title: "Part".into(), branch: "part".into() },
        ]
    }

    #[test]
    fn a_group_request_waits_for_its_parts_then_opens_from_the_coordinators_branch() {
        let dir = group_repo("lead");
        let mut repos = vec![RepoLand::new("app".into(), dir.clone(), "main".into(), sources())];
        let why = keep_lead_branch(&mut repos, "t-lead").unwrap_err();
        assert!(why.contains("part (\"Part\")") && why.contains("not merged into lead"), "{why}");
        assert_eq!(repos[0].sources.len(), 2, "a refusal changes nothing");

        sh(&dir, &["checkout", "-q", "lead"]);
        sh(&dir, &["merge", "-q", "--no-ff", "-m", "merge part", "part"]);
        keep_lead_branch(&mut repos, "t-lead").unwrap();
        assert_eq!(repos[0].sources.iter().map(|s| s.branch.as_str()).collect::<Vec<_>>(), ["lead"]);
    }

    #[test]
    fn a_repo_only_a_sub_thread_works_in_is_refused() {
        let dir = group_repo("missing");
        let mut repos = vec![RepoLand::new("app".into(), dir, "main".into(), sources()[1..].to_vec())];
        let why = keep_lead_branch(&mut repos, "t-lead").unwrap_err();
        assert!(why.contains("\"Part\" has a branch in app"), "{why}");
    }
}
