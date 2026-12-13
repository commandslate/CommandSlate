// The Pull requests reads against stand-in host CLIs: a `gh` and a `glab`
// that are shell scripts first on PATH, answering from files and writing down
// what they were asked. What the engine asks each host, and what it makes of
// every answer (a list, a signed-out refusal, a failure, a job's log), with no
// network and no sign-in. A machine with no CLI at all is not covered here:
// the engine also looks where the installers put them, outside PATH.
#![cfg(unix)]

use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::process::Command;

use cs_engine::ci::State;
use cs_engine::pull_requests::{read, read_log, Note, Place, Standing};
use cs_engine::ship::Host;

/// Answers `<name> <first> <second> ...` from `$FAKE/<name>-<first>-<second>.out`,
/// `.err` and `.code` (0 when there is none), and adds its arguments to `$FAKE/calls`.
const FAKE: &str = r#"#!/bin/sh
here="$(cd "$(dirname "$0")" && pwd)"
name="$(basename "$0")"
echo "$name $*" >> "$here/calls"
key="$here/$name-$1-$2"
[ -f "$key.out" ] && cat "$key.out"
[ -f "$key.err" ] && cat "$key.err" >&2
[ -f "$key.code" ] && exit "$(cat "$key.code")"
exit 0
"#;

struct Scratch {
    root: PathBuf,
    bin: PathBuf,
}

impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}

impl Scratch {
    fn new() -> Scratch {
        let root = std::env::temp_dir().join(format!("cs-engine-prs-host-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        let bin = root.join("bin");
        fs::create_dir_all(&bin).unwrap();
        for cli in ["gh", "glab"] {
            fs::write(bin.join(cli), FAKE).unwrap();
            fs::set_permissions(bin.join(cli), fs::Permissions::from_mode(0o755)).unwrap();
        }
        // First on PATH, where the engine looks before anywhere else.
        let path = std::env::var("PATH").unwrap_or_default();
        std::env::set_var("PATH", format!("{}:{path}", bin.display()));
        Scratch { root, bin }
    }

    /// What the host's CLI answers `<cli> <first> <second>` with from now on.
    fn answers(&self, key: &str, out: &str, err: &str, code: i32) {
        fs::write(self.bin.join(format!("{key}.out")), out).unwrap();
        fs::write(self.bin.join(format!("{key}.err")), err).unwrap();
        fs::write(self.bin.join(format!("{key}.code")), code.to_string()).unwrap();
    }

    /// What the CLIs were asked since the last look.
    fn asked(&self) -> Vec<String> {
        let calls = self.bin.join("calls");
        let said = fs::read_to_string(&calls).unwrap_or_default();
        let _ = fs::remove_file(calls);
        said.lines().map(String::from).collect()
    }

    /// A repo whose origin is [remote], with [branch] checked out and, when [pushed], on origin too.
    fn repo(&self, name: &str, remote: &str, branch: &str, pushed: bool) -> Place {
        let dir = self.root.join(name);
        fs::create_dir_all(&dir).unwrap();
        git(&dir, &["init", "-q", "-b", "main"]);
        fs::write(dir.join("README"), "hi\n").unwrap();
        git(&dir, &["add", "."]);
        git(&dir, &["commit", "-q", "-m", "first"]);
        git(&dir, &["remote", "add", "origin", remote]);
        git(&dir, &["checkout", "-q", "-b", branch]);
        if pushed {
            git(&dir, &["update-ref", &format!("refs/remotes/origin/{branch}"), "HEAD"]);
        }
        Place { repo: name.into(), dir: dir.to_string_lossy().into_owned(), branch: Some(branch.into()) }
    }
}

fn git(dir: &Path, args: &[&str]) {
    let out = Command::new("git").args(["-c", "user.name=t", "-c", "user.email=t@t"]).args(args).current_dir(dir).output().expect("git runs");
    assert!(out.status.success(), "git {args:?}: {}", String::from_utf8_lossy(&out.stderr));
}

const GH_LIST: &str = r#"[
  {"number": 7, "title": "Rate limit", "url": "https://github.com/o/r/pull/7", "state": "OPEN", "isDraft": false,
   "author": {"login": "sam"}, "headRefName": "feature/x", "baseRefName": "main", "updatedAt": "2026-01-01T00:00:00Z",
   "reviewDecision": "REVIEW_REQUIRED",
   "statusCheckRollup": [
     {"__typename": "CheckRun", "name": "test", "status": "COMPLETED", "conclusion": "FAILURE", "detailsUrl": "https://github.com/o/r/actions/runs/1/job/22"},
     {"__typename": "CheckRun", "name": "lint", "status": "COMPLETED", "conclusion": "SUCCESS", "detailsUrl": "https://github.com/o/r/actions/runs/1/job/21"}
   ]},
  {"number": 3, "title": "Earlier try", "url": "https://github.com/o/r/pull/3", "state": "MERGED", "isDraft": false,
   "headRefName": "feature/x", "baseRefName": "main", "mergedAt": "2025-12-01T00:00:00Z", "statusCheckRollup": []}
]"#;

const GH_LOG: &str = "test\tRun sh test.sh\t2026-12-06T17:09:08.7123114Z ^[[36;1msh test.sh^[[0m\n\
test\tRun sh test.sh\t2026-12-06T17:09:08.7269258Z FAIL: add.sh 2 3 gave -1, expected 5\n\
test\tRun sh test.sh\t2026-12-06T17:09:08.7288287Z ##[error]Process completed with exit code 1.\n";

const GH_RUNS: &str = r#"[
  {"name": "Deploy", "workflowName": "Deploy", "status": "completed", "conclusion": "success", "url": "https://github.com/o/r/actions/runs/9", "headSha": "abc"}
]"#;

const GLAB_LIST: &str = r#"[
  {"iid": 12, "title": "Fix", "web_url": "https://gitlab.com/o/r/-/merge_requests/12", "state": "opened", "draft": true,
   "author": {"username": "kit"}, "source_branch": "fix/y", "target_branch": "main", "updated_at": "2026-01-01T00:00:00.000Z"}
]"#;

const GLAB_MERGED_LIST: &str = r#"[
  {"iid": 166, "title": "Broadcast UI", "web_url": "https://gitlab.com/o/r/-/merge_requests/166", "state": "merged", "draft": false,
   "author": {"username": "kit"}, "source_branch": "fix/y", "target_branch": "staging", "merged_at": "2026-01-02T00:00:00.000Z", "updated_at": "2026-01-02T00:00:00.000Z"},
  {"iid": 150, "title": "Earlier try", "web_url": "https://gitlab.com/o/r/-/merge_requests/150", "state": "merged", "draft": false,
   "author": {"username": "kit"}, "source_branch": "fix/y", "target_branch": "staging", "merged_at": "2026-01-01T00:00:00.000Z", "updated_at": "2026-01-01T00:00:00.000Z"}
]"#;

const GLAB_PIPELINE: &str = r#"{"status": "failed", "jobs": [
  {"id": 3, "name": "test", "status": "failed", "web_url": "https://gitlab.com/o/r/-/jobs/3"},
  {"id": 4, "name": "lint", "status": "failed", "allow_failure": true}
]}"#;

// One test: PATH is the whole process's, so the scenarios run in turn.
#[test]
fn the_hosts_clis_are_asked_and_answered() {
    let scratch = Scratch::new();

    // GitHub: a thread's branch lists its requests in any state, the open one first, with its checks;
    // a merged request also reads its target branch's checks.
    let github = scratch.repo("api", "git@github.com:o/r.git", "feature/x", true);
    scratch.answers("gh-pr-list", GH_LIST, "", 0);
    scratch.answers("gh-run-list", GH_RUNS, "", 0);
    let listing = read(&github, None);
    assert_eq!((listing.note, listing.host), (Note::None, Some(Host::GitHub)));
    assert_eq!(listing.requests.iter().map(|r| (r.number, r.standing)).collect::<Vec<_>>(), [(Some(7), Standing::Open), (Some(3), Standing::Merged)]);
    let open = &listing.requests[0];
    assert_eq!(open.checks.iter().map(|c| (c.name.as_str(), c.state)).collect::<Vec<_>>(), [("test", State::Failed), ("lint", State::Passed)]);
    assert_eq!(open.to_json()["checksState"], "failed");
    assert!(open.target_checks.is_empty());
    let merged = &listing.requests[1];
    assert_eq!(merged.target_checks.iter().map(|c| (c.name.as_str(), c.state)).collect::<Vec<_>>(), [("Deploy", State::Passed)]);
    assert_eq!(merged.to_json()["targetChecksState"], "passed");
    let asked = scratch.asked();
    assert_eq!(asked.len(), 2, "list plus target branch runs: {asked:?}");
    assert!(asked[0].starts_with("gh pr list --head feature/x --state all "), "{asked:?}");
    assert!(asked[1].starts_with("gh run list --branch main "), "{asked:?}");

    // A project's list asks for the open ones alone, of any branch.
    let project = Place { branch: None, ..github.clone() };
    assert_eq!(read(&project, None).note, Note::None);
    assert!(scratch.asked()[0].starts_with("gh pr list --state open "));

    // The failed job's log: its failed steps alone, the job and step said once, colours and times gone.
    let job = "https://github.com/o/r/actions/runs/1/job/22";
    scratch.answers("gh-run-view", GH_LOG, "", 0);
    let log = read_log(&github.dir, None, job, true, 50).unwrap();
    assert_eq!(log, "# test / Run sh test.sh\nsh test.sh\nFAIL: add.sh 2 3 gave -1, expected 5\n##[error]Process completed with exit code 1.");
    assert_eq!(scratch.asked(), ["gh run view --job 22 --log-failed"]);
    // A job that passed has no failed steps: all of it is asked for.
    read_log(&github.dir, None, job, false, 50).unwrap();
    assert_eq!(scratch.asked(), ["gh run view --job 22 --log"]);
    // A job still running has no log: the host's own words, never empty text.
    scratch.answers("gh-run-view", "", "job 22 is still in progress; logs will be available when it is complete\n", 1);
    assert_eq!(read_log(&github.dir, None, job, true, 50).unwrap_err(), "job 22 is still in progress; logs will be available when it is complete");
    scratch.answers("gh-run-view", "\n", "", 0);
    assert!(read_log(&github.dir, None, job, true, 50).unwrap_err().contains("empty"));
    // A link that names no job is never handed to the CLI.
    scratch.asked();
    assert!(read_log(&github.dir, None, "https://ci.example/1", true, 50).is_err());
    assert!(scratch.asked().is_empty());

    // Signed out, and a failure of the host's own, are told apart; neither reads as "no requests".
    scratch.answers("gh-pr-list", "", "To get started with GitHub CLI, please run:  gh auth login\n", 4);
    let signed_out = read(&github, None);
    assert_eq!((signed_out.note, signed_out.requests.len()), (Note::SignedOut, 0));
    scratch.answers("gh-pr-list", "", "HTTP 502: Bad Gateway (https://api.github.com/graphql)\n", 1);
    let failed = read(&github, None);
    assert_eq!(failed.note, Note::Failed);
    assert_eq!(failed.error.as_deref(), Some("HTTP 502: Bad Gateway (https://api.github.com/graphql)"));
    // An answer that is not a list reads as none, not a crash.
    scratch.answers("gh-pr-list", "<html>proxy</html>", "", 0);
    assert_eq!((read(&github, None).note, read(&github, None).requests.len()), (Note::None, 0));
    scratch.asked();

    // A branch origin never had: said without asking the host.
    let unpushed = scratch.repo("web", "git@github.com:o/web.git", "feature/new", false);
    assert_eq!(read(&unpushed, None).note, Note::Unpushed);
    assert!(scratch.asked().is_empty());

    // GitLab: the list names no pipeline, so each open request's is read after it.
    let gitlab = scratch.repo("site", "git@gitlab.com:o/r.git", "fix/y", true);
    scratch.answers("glab-mr-list", GLAB_LIST, "", 0);
    scratch.answers("glab-ci-get", GLAB_PIPELINE, "", 0);
    let listing = read(&gitlab, None);
    assert_eq!((listing.note, listing.host), (Note::None, Some(Host::GitLab)));
    let mr = &listing.requests[0];
    assert_eq!((mr.number, mr.draft, mr.reference().as_str()), (Some(12), true, "MR !12"));
    assert_eq!(
        mr.checks.iter().map(|c| (c.name.as_str(), c.state, c.allowed_to_fail)).collect::<Vec<_>>(),
        [("test", State::Failed, false), ("lint", State::Failed, true)]
    );
    let asked = scratch.asked();
    assert!(asked[0].starts_with("glab mr list --source-branch fix/y --all "), "{asked:?}");
    // Its own merge request pipeline ref first; it answered, so the branch is not asked.
    assert_eq!(asked[1], "glab ci get --branch refs/merge-requests/12/head -F json");
    assert_eq!(asked.len(), 2, "{asked:?}");
    scratch.answers("glab-ci-trace", "\u{1b}[31mrspec failed\u{1b}[0m\nERROR: Job failed: exit code 1\n", "", 0);
    assert_eq!(read_log(&gitlab.dir, None, "https://gitlab.com/o/r/-/jobs/3", true, 50).unwrap(), "rspec failed\nERROR: Job failed: exit code 1");
    assert_eq!(scratch.asked(), ["glab ci trace 3"]);

    // GitLab merged into staging: reads staging's pipeline once, attached to the newest merged MR targeting staging.
    scratch.answers("glab-mr-list", GLAB_MERGED_LIST, "", 0);
    let landed = read(&gitlab, None);
    assert_eq!(landed.requests.len(), 2);
    assert_eq!(
        landed.requests[0].target_checks.iter().map(|c| (c.name.as_str(), c.state)).collect::<Vec<_>>(),
        [("test", State::Failed), ("lint", State::Failed)]
    );
    assert_eq!(landed.requests[0].to_json()["targetChecksState"], "failed");
    assert!(landed.requests[1].target_checks.is_empty(), "older merged MR into same target branch is not duplicated");
    let asked = scratch.asked();
    assert_eq!(asked.len(), 2, "list plus one staging pipeline read: {asked:?}");
    assert_eq!(asked[1], "glab ci get --branch staging -F json");

    // A remote on neither host is unsupported, unless the workspace says which host its server is.
    let elsewhere = scratch.repo("lib", "git@git.example.com:o/lib.git", "feature/z", true);
    assert_eq!(read(&elsewhere, None).note, Note::Unsupported);
    assert!(scratch.asked().is_empty());
    scratch.answers("glab-mr-list", "[]", "", 0);
    let configured = read(&elsewhere, Some(Host::GitLab));
    assert_eq!((configured.note, configured.host, configured.requests.len()), (Note::None, Some(Host::GitLab), 0));
}
