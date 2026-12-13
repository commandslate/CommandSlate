// The verbs an outside agent runs the whole loop with, beside the thread
// verbs (`cli_threads.rs`): `team.list`, `team.show` and `team.ask` (the
// workspace's teammates, the Scoper always among them), `project.show` (what
// a repo is, as an agent needs to understand it) and `thread.watch` (wait on
// several threads and teammates for the first that needs attention).
//
// An outside agent talks to a teammate in a chat of its own with it
// (`team::scoped_id`), apart from the operator's: its reply, its thread
// proposal, its tickets and its questions come back in `team.ask`'s answer,
// and none is shown in the app as a card or a prompt. The operator reads
// that chat beside their own. Tool approvals stay with the operator, always:
// `team.ask` then answers needs_operator. `slatectl` is the operator, so its
// `team ask` is a turn in the operator's own chat.

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use serde_json::{json, Value};

use super::cli_threads::{clip, folders_of, leaf, status_line, text, with_changed_files, Call, Facts, Host, Verbs};
use super::*;
use crate::async_client::AsyncClient;
use crate::cli_host::Answer;
use crate::teammate_proposals as props;

/// How much of a README or an agent instructions file `project.show` quotes.
const EXCERPT_MAX: usize = 2000;

/// How many of a project's threads, branches and targets it lists.
const RECENT_THREADS: usize = 10;
const BRANCHES_MAX: usize = 30;
const TARGETS_MAX: usize = 30;

/// How long `project.show` waits for the host's CLI for open requests.
const REQUESTS_BUDGET: Duration = Duration::from_secs(20);

/// How many lines of a teammate's chat `team.show` returns by default.
const TEAM_LINES: usize = 40;

/// The grace a turn just sent has to show as working.
const TURN_GRACE_MS: i64 = 20_000;

/// The poll between reads while waiting.
const POLL: Duration = Duration::from_millis(500);

/// A teammate as one read sees it now.
pub(super) struct MateNow {
    /// The teammate's id.
    id: String,
    /// The chat read: the teammate's id, or an outside agent's chat with it.
    chat: String,
    name: String,
    pub(super) working: bool,
    pub(super) approvals: Vec<Value>,
    /// The chat's standing proposal's id and block.
    standing: Option<(String, crate::team::ThreadProposal)>,
    /// The last reply in full, blocks and all.
    last_reply: String,
    pub(super) errored: Option<String>,
    messages: Vec<Value>,
    /// Its presence as the Team shows it.
    presence: crate::team::State,
}

impl MateNow {
    /// What it asks the operator for: its tool approvals.
    fn approval_lines(&self) -> Vec<String> {
        self.approvals
            .iter()
            .map(|a| {
                let what = [text(a, "title"), text(a, "tool"), text(a, "toolName")].into_iter().find(|s| !s.is_empty()).unwrap_or_default();
                format!("Allow {what}?")
            })
            .collect()
    }

    /// Whether the chat read is an outside agent's.
    fn outside(&self) -> bool {
        team::scope_of(&self.chat).1.is_some()
    }

    /// The agent's messages since the last turn sent to it.
    pub(super) fn turn_reply(&self) -> String {
        let start = self.last_ask().map_or(0, |i| i + 1);
        self.messages[start..].iter().filter(|m| text(m, "kind") == "assistant").map(|m| text(m, "text")).collect::<Vec<_>>().join("\n\n")
    }

    /// Where the chat's last message to the teammate is.
    fn last_ask(&self) -> Option<usize> {
        self.messages.iter().rposition(|m| matches!(text(m, "kind").as_str(), "user" | "relay"))
    }

    /// How many messages the chat holds to the teammate: one more once a
    /// message sent has landed.
    fn asks(&self) -> usize {
        self.messages.iter().filter(|m| matches!(text(m, "kind").as_str(), "user" | "relay")).count()
    }

    /// Whether the last message to it has a reply or an error after it.
    pub(super) fn answered(&self) -> bool {
        let start = self.last_ask().map_or(0, |i| i + 1);
        self.messages[start..].iter().any(|m| matches!(text(m, "kind").as_str(), "assistant" | "error"))
    }
}

/// The proposal [view] of chat [chat] ends on, while nothing has become of
/// it: one that was started, dismissed or handed to an outside agent no
/// longer stands.
fn unsettled(ws: &Path, chat: &str, view: Option<&crate::team::ChatView>) -> Option<(String, crate::team::ThreadProposal)> {
    let standing = view.and_then(props::Standing::of)?;
    (!props::settled(ws, chat).contains_key(standing.id())).then(|| (standing.id().to_string(), standing.thread().clone()))
}

/// The chat with teammate [mate] that [c]'s caller talks in: an outside
/// agent's own, or the operator's. An outside agent with no id a chat can be
/// named by is refused: it must never fall through to the operator's chat.
fn chat_for(c: &Call, mate: &str) -> Result<String, Answer> {
    match c.outside_agent() {
        Some(agent) => Ok(team::scoped_id(mate, agent)),
        None if c.is_outside() => {
            Err(Answer::error("failed", "This outside agent has no id a chat can be named by. Link it again in CommandSlate's settings."))
        }
        None => Ok(mate.to_string()),
    }
}

/// A teammate's state for an agent: busy, waiting (on the operator), or
/// as the Team names it.
fn mate_state(m: &Value) -> &'static str {
    match text(m, "state").as_str() {
        "working" => "busy",
        "needsYou" => "waiting",
        "error" => "error",
        "newReply" | "idle" => "idle",
        _ => "asleep",
    }
}

/// [named] in [roster] (listTeam's teammates): by id, name, or role.
fn find_mate<'a>(roster: &'a [Value], named: &str, list_hint: &str) -> Result<&'a Value, Answer> {
    let want = named.trim().to_lowercase();
    if let Some(m) = roster.iter().find(|m| text(m, "id") == named.trim()) {
        return Ok(m);
    }
    let by_name: Vec<&Value> = roster.iter().filter(|m| text(m, "name").to_lowercase() == want).collect();
    let by_role: Vec<&Value> = roster.iter().filter(|m| text(m, "role").to_lowercase() == want).collect();
    let shown = || roster.iter().map(|m| format!("{} ({}, {})", text(m, "name"), text(m, "role"), text(m, "id"))).collect::<Vec<_>>().join(", ");
    match (by_name.as_slice(), by_role.as_slice()) {
        ([one], _) | ([], [one]) => Ok(one),
        ([], []) => Err(Answer::error("notFound", format!("No teammate \"{named}\". The team: {}. ({list_hint} lists it.)", shown()))),
        _ => Err(Answer::error("invalid", format!("\"{named}\" names more than one teammate. Name one by its id: {}.", shown()))),
    }
}

/// The text a project's file starts with, capped.
fn excerpt(path: &Path) -> Option<String> {
    let raw = std::fs::read_to_string(path).ok()?;
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    if trimmed.chars().count() <= EXCERPT_MAX {
        return Some(trimmed.to_string());
    }
    let cut: String = trimmed.chars().take(EXCERPT_MAX).collect();
    Some(format!("{}\n… (cut at {EXCERPT_MAX} characters; read the file for the rest)", cut.trim_end()))
}

/// A one-line description: the manifest's, else the README's first
/// paragraph of prose.
fn description(dir: &Path) -> Option<String> {
    let manifest = |name: &str, key: &str| -> Option<String> {
        let raw = std::fs::read_to_string(dir.join(name)).ok()?;
        if name.ends_with(".json") {
            return serde_json::from_str::<Value>(&raw).ok()?.get(key)?.as_str().map(String::from);
        }
        raw.lines().find_map(|l| l.trim().strip_prefix(&format!("{key} ="))).map(|v| v.trim().trim_matches('"').to_string())
    };
    let said = manifest("package.json", "description")
        .or_else(|| manifest("Cargo.toml", "description"))
        .or_else(|| manifest("pyproject.toml", "description"))
        .filter(|d| !d.trim().is_empty());
    if said.is_some() {
        return said;
    }
    let readme = ["README.md", "readme.md", "README"].iter().find_map(|n| std::fs::read_to_string(dir.join(n)).ok())?;
    let paragraph: Vec<&str> = readme
        .lines()
        .map(str::trim)
        .skip_while(|l| l.is_empty() || l.starts_with('#') || l.starts_with('!') || l.starts_with('[') || l.starts_with('<'))
        .take_while(|l| !l.is_empty())
        .collect();
    Some(clip(&paragraph.join(" "), 300)).filter(|d| !d.is_empty())
}

/// The languages and frameworks a checkout shows, from its files and targets.
fn stack(dir: &Path, targets: &[crate::cli_host::Target]) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    let mut add = |s: &str| {
        if !out.iter().any(|x| x == s) {
            out.push(s.to_string());
        }
    };
    for t in targets {
        add(t.stack_name());
    }
    for (file, name) in [
        ("Cargo.toml", "Rust"),
        ("go.mod", "Go"),
        ("pyproject.toml", "Python"),
        ("requirements.txt", "Python"),
        ("package.json", "Node"),
        ("tsconfig.json", "TypeScript"),
        ("pubspec.yaml", "Flutter"),
        ("Gemfile", "Ruby"),
        ("Package.swift", "Swift"),
        ("build.gradle", "Gradle"),
        ("pom.xml", "Maven"),
    ] {
        if dir.join(file).exists() {
            add(name);
        }
    }
    if out.len() > 1 {
        out.retain(|s| s != "Shell");
    }
    out
}

/// A thread's outcome as a project's history names it.
fn thread_outcome(r: &Value) -> (&'static str, bool) {
    let set = |key: &str| r.get(key).is_some_and(|v| !v.is_null());
    let landed = text(r, "outcome") == "merged" || set("mergedAt");
    let outcome = if landed {
        "merged"
    } else if text(r, "outcome") == "abandoned" {
        "abandoned"
    } else if set(crate::thread_state::FINISHED) {
        "finished"
    } else if set("archivedAt") {
        "archived"
    } else {
        "open"
    };
    (outcome, landed)
}

impl Engine {
    /// The tool uses [target]'s live chat waits on the operator for.
    pub(super) fn session_approvals(&self, target: &ChatTarget) -> Vec<Value> {
        let st = self.state.locked();
        let Some(s) = st.by_key.get(&target.session_key()).and_then(|sid| st.sessions.get(sid)).filter(|s| s.running()) else {
            return Vec::new();
        };
        let pending = match &s.codex {
            Some(codex) => Value::Array(codex.approvals_json()),
            None => s.approvals.to_json(),
        };
        pending.as_array().cloned().unwrap_or_default()
    }

    /// Teammate chat [chat] now, read from its transcript and session.
    pub(super) fn mate_now(&self, ws: &Path, chat: &str) -> Result<MateNow, String> {
        let roster = team::read_team(ws)?;
        let t = team::find_chat(&roster, chat).ok_or_else(|| format!("no teammate {chat}"))?;
        let target = self.teammate_shown(ws, &t.id, team::chat_target(ws, &t));
        let (live, view) = self.teammate_view(&t, &target);
        let marks = team::read_presence(ws);
        let (presence, _) = team::presence(live, view.as_ref(), marks.get(&t.id));
        // A chat being woken for a send (a cold start behind its reply) is at work too.
        let working = view.as_ref().is_some_and(|v| v.working) || self.teammate_working(ws, &t.id) || self.wakes.waking(&target.session_key());
        Ok(MateNow {
            id: team::scope_of(chat).0.to_string(),
            chat: t.id.clone(),
            name: t.name.clone(),
            working,
            approvals: self.session_approvals(&target),
            standing: unsettled(ws, &t.id, view.as_ref()),
            last_reply: view.as_ref().map(|v| v.last_reply.clone()).unwrap_or_default(),
            errored: view.as_ref().and_then(|v| v.errored.clone()),
            messages: view.as_ref().map(|v| v.messages.iter().map(|m| m.to_json_with(false, false)).collect()).unwrap_or_default(),
            presence,
        })
    }

    async fn mate_now_async(self: &Arc<Self>, ws: &Path, id: &str) -> Result<MateNow, String> {
        let (eng, ws, id) = (self.clone(), ws.to_path_buf(), id.to_string());
        tokio::task::spawn_blocking(move || eng.mate_now(&ws, &id)).await.unwrap_or_else(|e| Err(e.to_string()))
    }

    /// The workspace a team or project verb is about, on disk.
    async fn loop_workspace<'a>(&self, hosts: &'a [Host], c: &Call) -> Result<(&'a Host, PathBuf), Answer> {
        let host = Verbs::workspace(hosts, &c.string("workspace").unwrap_or_else(|| ".".into()), c)?;
        let (root, dir) = (PathBuf::from(&self.config.data_root), host.dir.clone());
        let ws = tokio::task::spawn_blocking(move || threads::known_workspace(&root, &dir))
            .await
            .unwrap_or_else(|e| Err(e.to_string()))
            .map_err(|e| Answer::error("notFound", format!("{} could not be read: {e}", host.name)))?;
        Ok((host, ws))
    }

    /// The team as listTeam has it.
    async fn roster(self: &Arc<Self>, host: &Host, ws: &Path) -> Result<Vec<Value>, Answer> {
        let (eng, given, ws) = (self.clone(), host.dir.clone(), ws.to_path_buf());
        let read =
            tokio::task::spawn_blocking(move || eng.team_json(&given, &ws)).await.unwrap_or_else(|e| Err((ERROR_TEAM_UNREADABLE, e.to_string())));
        match read {
            Ok(v) => Ok(v.get("teammates").and_then(Value::as_array).cloned().unwrap_or_default()),
            Err((_, e)) => Err(Answer::error("failed", format!("The team could not be read: {e}"))),
        }
    }

    pub(super) async fn loop_verb(self: &Arc<Self>, client: &AsyncClient, hosts: &[Host], c: &Call, command: &str, budget: i64) -> Answer {
        match command {
            "thread.watch" => self.watch(client, hosts, c, budget).await,
            "project.show" => self.project_show(hosts, c).await,
            _ => {
                let (host, ws) = match self.loop_workspace(hosts, c).await {
                    Ok(found) => found,
                    Err(refusal) => return refusal,
                };
                match command {
                    "team.list" => self.team_list(host, &ws).await,
                    "team.show" => self.team_show(host, &ws, c).await,
                    _ => self.team_ask(client, host, &ws, c, budget).await,
                }
            }
        }
    }

    async fn team_list(self: &Arc<Self>, host: &Host, ws: &Path) -> Answer {
        let roster = match self.roster(host, ws).await {
            Ok(r) => r,
            Err(refusal) => return refusal,
        };
        let mut rows = Vec::new();
        let mut body = format!("The team of {} ({}):\n", host.name, host.id);
        for m in &roster {
            let state = mate_state(m);
            let mut row = json!({
                "id": text(m, "id"),
                "name": text(m, "name"),
                "role": text(m, "role"),
                "provider": text(m, "provider"),
                "canEdit": m.get("edits") == Some(&Value::Bool(true)),
                "state": state,
                "busy": state == "busy",
                "waitingOnOperator": state == "waiting",
            });
            for key in ["model", "effort", "caption"] {
                if let Some(v) = m.get(key).filter(|v| !v.is_null()) {
                    row[key] = v.clone();
                }
            }
            body.push_str(&format!(
                "  {} ({})  {}  {}{}, {state}\n",
                text(m, "name"),
                text(m, "id"),
                Some(text(m, "role")).filter(|r| !r.is_empty()).unwrap_or_else(|| "teammate".into()),
                Some(text(m, "model")).filter(|r| !r.is_empty()).unwrap_or_else(|| text(m, "provider")),
                if row["canEdit"] == true { ", may edit" } else { ", read only" },
            ));
            rows.push(row);
        }
        if roster.is_empty() {
            body.push_str("  No teammates.\n");
        }
        Answer::ok(body.trim_end(), json!({"workspace": host.name, "workspaceId": host.id, "teammates": rows}))
    }

    async fn team_show(self: &Arc<Self>, host: &Host, ws: &Path, c: &Call) -> Answer {
        let roster = match self.roster(host, ws).await {
            Ok(r) => r,
            Err(refusal) => return refusal,
        };
        let hint = if c.cli { "`slatectl team list`" } else { "cs_team_list" };
        let named = c.string("id").or_else(|| c.string("teammate")).unwrap_or_default();
        let m = match find_mate(&roster, &named, hint) {
            Ok(m) => m.clone(),
            Err(refusal) => return refusal,
        };
        // An outside agent reads its own chat with the teammate; the operator, theirs.
        let chat = match chat_for(c, &text(&m, "id")) {
            Ok(chat) => chat,
            Err(refusal) => return refusal,
        };
        let now = match self.mate_now_async(ws, &chat).await {
            Ok(now) => now,
            Err(e) => return Answer::error("failed", e),
        };
        let max = c.integer("lines").map_or(TEAM_LINES, |n| n.clamp(1, 2000) as usize);
        let mut tail: Vec<&Value> = Vec::new();
        let mut count = 0;
        for msg in now.messages.iter().rev().filter(|m| matches!(text(m, "kind").as_str(), "user" | "relay" | "assistant" | "error")) {
            count += text(msg, "text").matches('\n').count() + 1;
            tail.insert(0, msg);
            if count >= max {
                break;
            }
        }
        let label = |kind: &str| match kind {
            "assistant" => now.name.clone(),
            "error" => "Error".into(),
            _ => "Asked".into(),
        };
        // Its state in this chat: an outside agent's chat is idle or busy, never the operator's to answer.
        let state = match (now.outside(), now.working, now.approvals.is_empty()) {
            (_, _, false) => "waiting",
            (true, true, _) => "busy",
            (true, false, _) => "idle",
            (false, _, _) => mate_state(&m),
        };
        let mut body = format!("{} ({}), {}: {state}\n", now.name, now.id, text(&m, "role"));
        if now.outside() {
            body.push_str("This is your own chat with it, apart from the operator's.\n");
        }
        for line in now.approval_lines() {
            body.push_str(&format!("Waiting on the operator: {line}\n"));
        }
        // Its proposal: a card for the operator in theirs, the asker's in an outside agent's chat.
        let proposal = now.standing.as_ref().map(|(pid, p)| {
            let held_for = if now.outside() { c.name.clone() } else { "operator".into() };
            json!({"id": pid, "title": p.title, "repo": p.repo, "branch": p.branch, "brief": p.brief, "for": held_for})
        });
        if let Some(p) = &proposal {
            body.push_str(&format!(
                "Proposal (for {}): {} [{}{}]\n",
                text(p, "for"),
                text(p, "title"),
                text(p, "repo"),
                Some(text(p, "branch")).filter(|b| !b.is_empty()).map(|b| format!(", {b}")).unwrap_or_default()
            ));
        }
        if !tail.is_empty() {
            body.push('\n');
            body.push_str(&tail.iter().map(|l| format!("{}: {}", label(&text(l, "kind")), text(l, "text"))).collect::<Vec<_>>().join("\n"));
        }
        let mut data = json!({
            "id": now.id,
            "name": now.name,
            "role": text(&m, "role"),
            "state": state,
            "working": now.working,
            "transcript": tail.iter().map(|l| json!({"role": if text(l, "kind") == "assistant" { "teammate" } else { "asker" }, "kind": text(l, "kind"), "text": text(l, "text")})).collect::<Vec<_>>(),
            "pending": now.approval_lines(),
        });
        if let Some(p) = proposal {
            data["proposal"] = p;
        }
        Answer::ok(body.trim_end(), data)
    }

    /// `team.ask`: a message to a teammate as an outside agent's turn, then
    /// everything it produces for the operator returned to the agent.
    async fn team_ask(self: &Arc<Self>, client: &AsyncClient, host: &Host, ws: &Path, c: &Call, budget: i64) -> Answer {
        let deadline = now_ms() + budget.max(0);
        let roster = match self.roster(host, ws).await {
            Ok(r) => r,
            Err(refusal) => return refusal,
        };
        let hint = if c.cli { "`slatectl team list`" } else { "cs_team_list" };
        let named = c.string("id").or_else(|| c.string("teammate")).unwrap_or_else(|| "scoper".into());
        let m = match find_mate(&roster, &named, hint) {
            Ok(m) => m.clone(),
            Err(refusal) => return refusal,
        };
        let id = text(&m, "id");
        // An outside agent asks in its own chat with the teammate; `slatectl` is the operator, in theirs.
        let chat = match chat_for(c, &id) {
            Ok(chat) => chat,
            Err(refusal) => return refusal,
        };
        let message = c.string("message");
        let now = match self.mate_now_async(ws, &chat).await {
            Ok(now) => now,
            Err(e) => return Answer::error("failed", e),
        };
        if !now.approvals.is_empty() {
            return self.mate_answer(ws, &now, c, "needs_operator", Vec::new()).await;
        }
        // A sent message counts once it has landed in the chat (one more ask
        // than now); a reply is one after it.
        let asked_before = now.asks();
        let mut grace_ends = now_ms();
        match &message {
            Some(_) if now.working => {
                let whose = if now.outside() { "your last message" } else { "a turn" };
                return Answer::error(
                    "busy",
                    format!("{} is still working on {whose}. Ask again without a message to wait for its reply.", now.name),
                );
            }
            Some(said) => {
                let mut turn = json!({"workspaceDir": host.dir, "teammateId": id, "text": said});
                if let Some(agent) = c.outside_agent() {
                    turn["outsideAgent"] = json!({"id": agent, "name": c.name});
                }
                match client.request_any("teammateTurn", turn).await {
                    Some(r) if r.get("type").and_then(Value::as_str) != Some("error") => {}
                    Some(r) => {
                        return Answer::error(
                            "failed",
                            format!("{} did not take the message: {}", now.name, r.get("message").and_then(Value::as_str).unwrap_or("refused")),
                        )
                    }
                    None => return Answer::error("failed", "The engine did not answer."),
                }
                grace_ends += TURN_GRACE_MS;
            }
            None if now.messages.is_empty() => {
                return Answer::error("invalid", format!("Say what to ask {} with message. Nothing of yours is waiting on it.", now.name));
            }
            None => {}
        }
        loop {
            let now = match self.mate_now_async(ws, &chat).await {
                Ok(now) => now,
                Err(e) => return Answer::error("failed", e),
            };
            if !now.approvals.is_empty() {
                return self.mate_answer(ws, &now, c, "needs_operator", Vec::new()).await;
            }
            // Done when it is not at work (nor being woken) and the message,
            // landed, has its reply; or, a while on with nothing at work, its
            // turn ended without one.
            let landed = message.is_none() || now.asks() > asked_before;
            if !now.working && landed && (now.answered() || now_ms() >= grace_ends) {
                let status = if now.answered() && now.errored.is_some() { "failed" } else { "replied" };
                return self.mate_answer(ws, &now, c, status, props::questions_in(&now.last_reply)).await;
            }
            // Sent, but never landed and nothing at work: the message was lost.
            if !now.working && !landed && now_ms() >= grace_ends {
                return Answer::error("failed", format!("{} did not get the message: no turn began. Ask again.", now.name));
            }
            if now_ms() >= deadline {
                return self.mate_answer(ws, &now, c, "working", Vec::new()).await;
            }
            tokio::time::sleep(POLL).await;
        }
    }

    /// What `team.ask` returns: the teammate's reply and everything it put
    /// up for the asker, its proposal settled as the asker's so the app
    /// never shows it.
    async fn mate_answer(self: &Arc<Self>, ws: &Path, now: &MateNow, c: &Call, status: &'static str, questions: Vec<Value>) -> Answer {
        let asker = c.name.as_str();
        // The operator at `slatectl` is told its commands; an outside agent, its tools.
        let (ask_again, ask) = if c.cli {
            (format!("Run `slatectl team ask {}` again without a message", now.id), format!("`slatectl team ask {}`", now.id))
        } else {
            ("Call cs_team_ask again without a message".to_string(), "cs_team_ask".to_string())
        };
        let mut proposals = Vec::new();
        let mut tickets = Vec::new();
        // Only an outside agent's chat hands over what it put up; the operator's shows it as cards.
        if now.outside() && (status == "replied" || status == "failed") {
            if let Some((pid, p)) = &now.standing {
                let made = json!({"agent": asker}).as_object().cloned().unwrap_or_default();
                let (w, mate, pid2) = (ws.to_path_buf(), now.chat.clone(), pid.clone());
                let _ = tokio::task::spawn_blocking(move || props::settle(&w, &mate, &pid2, "outside", made)).await;
                let mut entry =
                    json!({"kind": "thread", "title": p.title, "repo": p.repo, "branch": p.branch, "brief": p.brief, "fromTeammate": now.id});
                if p.repo.is_empty() {
                    entry.as_object_mut().unwrap().remove("repo");
                }
                proposals.push(entry);
            }
            let (w, chat) = (ws.to_path_buf(), now.chat.clone());
            tickets = tokio::task::spawn_blocking(move || props::take_tickets(&w, &chat)).await.unwrap_or_default();
        }
        let reply = now.turn_reply();
        let pending = now.approval_lines();
        let mut body = match status {
            "needs_operator" => format!(
                "{} is waiting on the operator: {}\n{}{ask_again} to wait for the reply once they have.",
                now.name,
                pending.join("; "),
                if c.cli {
                    "Answer it in CommandSlate. "
                } else {
                    "Tool approvals are the operator's: tell them to answer it in CommandSlate, and do not answer for them. "
                },
            ),
            "working" => format!("{} is still working. {ask_again} to wait for its reply.", now.name),
            "failed" => format!("{}'s turn ended with an error: {}", now.name, now.errored.clone().unwrap_or_default()),
            _ if reply.is_empty() => format!("{} replied with nothing to show.", now.name),
            _ => reply.clone(),
        };
        for p in &proposals {
            body.push_str(&format!(
                "\n\nThread proposal: {}\n  repo: {}\n  branch: {}\n  brief: {}\nStart it with cs_thread_start (title, repo, branch, brief, fromTeammate: {}) if you may start threads; otherwise hand it to the operator.",
                text(p, "title"),
                text(p, "repo"),
                text(p, "branch"),
                text(p, "brief"),
                now.id
            ));
        }
        for t in &tickets {
            let kind = t.get("kind").and_then(Value::as_str).unwrap_or("ticket");
            let mut said = kind.to_string();
            said[..1].make_ascii_uppercase();
            let from = match (t.get("plugin").and_then(Value::as_str), t.get("tool").and_then(Value::as_str)) {
                (Some(p), Some(tool)) if !p.is_empty() => format!(" (from {p}'s {tool})"),
                _ => String::new(),
            };
            body.push_str(&format!("\n\n{said} proposal{from}: {}", serde_json::to_string(&t["arguments"]).unwrap_or_default()));
        }
        if !questions.is_empty() {
            body.push_str("\n\nIt asks you:");
            for q in &questions {
                body.push_str(&format!("\n  {}: {}", text(q, "id"), text(q, "question")));
                if let Some(r) = q.get("recommended").and_then(Value::as_str) {
                    body.push_str(&format!(" (recommended: {r})"));
                }
            }
            if c.cli {
                body.push_str(&format!("\nAnswer with {ask}."));
            } else {
                body.push_str(&format!("\nAnswer what you know from the work with {ask}; put the rest to the operator and pass on their answer."));
            }
        }
        // `status` is the call's (`Answer::of`); the teammate's turn is `teammateStatus`.
        let data = json!({
            "teammate": {"id": now.id, "name": now.name},
            "teammateStatus": status,
            "reply": reply,
            "proposals": proposals,
            "tickets": tickets,
            "questions": questions,
            "pending": pending,
        });
        let outcome = match status {
            "needs_operator" => "waiting",
            "working" => "timeout",
            "failed" => "failed",
            _ => "ok",
        };
        Answer::of(outcome, body, data)
    }

    /// `project.show`: a repo as an agent needs to understand it, or every
    /// repo of a workspace in brief.
    async fn project_show(self: &Arc<Self>, hosts: &[Host], c: &Call) -> Answer {
        let host = match Verbs::workspace(hosts, &c.string("workspace").unwrap_or_else(|| ".".into()), c) {
            Ok(h) => h,
            Err(refusal) => return refusal,
        };
        let named = c.string("repo").or_else(|| c.string("id"));
        let Some(named) = named else {
            return self.workspace_brief(host, c).await;
        };
        let want = leaf(&named).to_lowercase();
        let Some(folder) = host.folders.iter().find(|f| leaf(f).to_lowercase() == want).cloned() else {
            let names: Vec<String> = host.folders.iter().map(|f| leaf(f)).collect();
            return Answer::error("notFound", format!("No repo \"{named}\" in {}. Its repos: {}.", host.name, names.join(", ")));
        };
        let repo = leaf(&folder);
        let dir = folder.clone();
        let local = tokio::task::spawn_blocking(move || {
            let path = Path::new(&dir);
            let targets = crate::cli_host::targets(path);
            let git = |args: &[&str]| {
                let r = crate::worktrees::git(&dir, args, Some(Duration::from_secs(10)));
                r.ok.then(|| r.out().to_string())
            };
            let branches: Vec<String> =
                git(&["branch", "--format=%(refname:short)", "--sort=-committerdate"]).unwrap_or_default().lines().map(String::from).take(BRANCHES_MAX).collect();
            let current = git(&["rev-parse", "--abbrev-ref", "HEAD"]);
            let default = git(&["symbolic-ref", "--short", "refs/remotes/origin/HEAD"]).map(|b| b.trim_start_matches("origin/").to_string());
            let last = git(&["log", "-5", "--format=%h %s (%cr)"]).unwrap_or_default();
            let instructions: Vec<(String, String)> = ["CLAUDE.md", "AGENTS.md", ".github/copilot-instructions.md"]
                .iter()
                .filter_map(|n| excerpt(&path.join(n)).map(|e| (n.to_string(), e)))
                .collect();
            let readme = ["README.md", "readme.md", "README"].iter().find_map(|n| excerpt(&path.join(n)));
            json!({
                "description": description(path),
                "stack": stack(path, &targets),
                "targets": targets.iter().take(TARGETS_MAX).map(|t| json!({"id": t.id(), "stack": t.stack, "command": t.command, "longRunning": t.long_running, "default": t.is_default})).collect::<Vec<_>>(),
                "branches": branches,
                "currentBranch": current,
                "defaultBranch": default,
                "recentCommits": last.lines().collect::<Vec<_>>(),
                "readme": readme,
                "instructions": instructions.iter().map(|(n, e)| json!({"file": n, "excerpt": e})).collect::<Vec<_>>(),
            })
        })
        .await
        .unwrap_or_default();
        // Open requests and their checks, from the operator's signed-in gh or glab.
        let requests = if c.flag("skipRequests") {
            json!({"skipped": true})
        } else {
            let (ws_dir, place) = (host.dir.clone(), crate::pull_requests::Place { repo: repo.clone(), dir: folder.clone(), branch: None });
            let read = tokio::task::spawn_blocking(move || {
                let listing = crate::pull_requests::read(&place, crate::ci::configured_host(Path::new(&ws_dir)));
                match (&listing.error, listing.requests.is_empty()) {
                    (Some(e), _) => json!({"error": e}),
                    _ => json!({"open": listing.requests.iter().map(|r| r.to_json()).collect::<Vec<_>>(), "note": listing.note.wire()}),
                }
            });
            // The answer waits this long at most. Each gh or glab call in the
            // read is killed at its own limit (`ci::cli`), so a read left
            // behind ends soon after and hung CLIs do not pile up.
            match tokio::time::timeout(REQUESTS_BUDGET, read).await {
                Ok(Ok(v)) => v,
                _ => json!({"error": "The host's CLI did not answer in time."}),
            }
        };
        // Its threads, newest first, with how each ended.
        let mut mine: Vec<&Value> = host
            .threads
            .iter()
            .filter(|r| r.get("parentId").is_none_or(Value::is_null) && folders_of(r).iter().any(|f| leaf(f).eq_ignore_ascii_case(&repo)))
            .collect();
        mine.sort_by_cached_key(|r| {
            std::cmp::Reverse(
                [text(r, "lastWorkedAt"), text(r, "lastActiveAt"), text(r, "createdAt")].into_iter().find(|s| !s.is_empty()).unwrap_or_default(),
            )
        });
        let recent: Vec<Value> = mine
            .iter()
            .take(RECENT_THREADS)
            .map(|r| {
                let (outcome, landed) = thread_outcome(r);
                let mut row = json!({"id": text(r, "id"), "title": text(r, "title"), "outcome": outcome, "landed": landed});
                for key in [crate::thread_state::FINISHED, "needsYou", "startedBy", "lastActiveAt"] {
                    if let Some(v) = r.get(key).filter(|v| !v.is_null()) {
                        row[key] = v.clone();
                    }
                }
                row
            })
            .collect();
        let mut data = local.as_object().cloned().unwrap_or_default();
        data.insert("repo".into(), repo.clone().into());
        data.insert("path".into(), folder.clone().into());
        data.insert("workspace".into(), host.name.clone().into());
        data.insert("workspaceId".into(), host.id.clone().into());
        data.insert("requests".into(), requests);
        data.insert("recentThreads".into(), recent.into());
        let d = Value::Object(data);
        let mut body = format!("{repo} ({folder}) in {}\n", host.name);
        if let Some(desc) = d.get("description").and_then(Value::as_str) {
            body.push_str(&format!("What it is: {desc}\n"));
        }
        let joined = |key: &str| {
            d.get(key).and_then(Value::as_array).map(|a| a.iter().filter_map(Value::as_str).collect::<Vec<_>>().join(", ")).unwrap_or_default()
        };
        body.push_str(&format!("Stack: {}\n", joined("stack")));
        body.push_str(&format!(
            "Branch: {} (default {})\n",
            d.get("currentBranch").and_then(Value::as_str).unwrap_or("?"),
            d.get("defaultBranch").and_then(Value::as_str).unwrap_or("unknown")
        ));
        let targets: Vec<String> =
            d["targets"].as_array().into_iter().flatten().map(|t| format!("{} ({})", text(t, "id"), text(t, "command"))).collect();
        if !targets.is_empty() {
            body.push_str(&format!("Run/build/test targets: {}\n", targets.join("; ")));
        }
        match d["requests"].get("open").and_then(Value::as_array) {
            Some(open) if !open.is_empty() => {
                body.push_str("Open requests:\n");
                for r in open {
                    let checks = r["checks"]
                        .as_array()
                        .map(|c| c.iter().map(|c| format!("{} {}", text(c, "name"), text(c, "state"))).collect::<Vec<_>>().join(", "))
                        .unwrap_or_default();
                    body.push_str(&format!(
                        "  #{} {} [{}] {}\n",
                        r["number"],
                        text(r, "title"),
                        text(r, "branch"),
                        if checks.is_empty() { String::new() } else { format!("checks: {checks}") }
                    ));
                }
            }
            Some(_) => body.push_str("Open requests: none\n"),
            None => {
                if let Some(e) = d["requests"].get("error").and_then(Value::as_str) {
                    body.push_str(&format!("Open requests: could not be read ({e})\n"));
                }
            }
        }
        if !recent_is_empty(&d) {
            body.push_str("Recent threads:\n");
            for r in d["recentThreads"].as_array().into_iter().flatten() {
                body.push_str(&format!(
                    "  {}  {}  {}{}\n",
                    text(r, "id"),
                    text(r, "title"),
                    text(r, "outcome"),
                    if r["landed"] == true { ", landed" } else { "" }
                ));
            }
        }
        for i in d["instructions"].as_array().into_iter().flatten() {
            body.push_str(&format!("\n{}:\n{}\n", text(i, "file"), text(i, "excerpt")));
        }
        if let Some(readme) = d.get("readme").and_then(Value::as_str) {
            body.push_str(&format!("\nREADME:\n{readme}\n"));
        }
        Answer::ok(body.trim_end(), d)
    }

    async fn workspace_brief(&self, host: &Host, c: &Call) -> Answer {
        let folders = host.folders.clone();
        let threads = host.threads.clone();
        let rows = tokio::task::spawn_blocking(move || {
            folders
                .iter()
                .map(|f| {
                    let path = Path::new(f);
                    let targets = crate::cli_host::targets(path);
                    let branch = crate::worktrees::git(f, &["rev-parse", "--abbrev-ref", "HEAD"], Some(Duration::from_secs(5)));
                    let open = threads.iter().filter(|r| folders_of(r).iter().any(|x| x == f) && thread_outcome(r).0 == "open").count();
                    json!({
                        "repo": leaf(f),
                        "path": f,
                        "description": description(path),
                        "stack": stack(path, &targets),
                        "currentBranch": branch.ok.then(|| branch.out().to_string()),
                        "openThreads": open,
                    })
                })
                .collect::<Vec<_>>()
        })
        .await
        .unwrap_or_default();
        let mut body = format!("{} ({}): {} repos\n", host.name, host.id, rows.len());
        for r in &rows {
            let stack: Vec<&str> = r["stack"].as_array().into_iter().flatten().filter_map(Value::as_str).collect();
            body.push_str(&format!(
                "  {}  [{}]  {}  {} open thread(s){}\n",
                text(r, "repo"),
                stack.join(", "),
                r["currentBranch"].as_str().unwrap_or("?"),
                r["openThreads"],
                r["description"].as_str().map(|d| format!("\n      {d}")).unwrap_or_default()
            ));
        }
        let read = if c.cli { "`slatectl project show <repo>`" } else { "cs_project_read and its repo" };
        body.push_str(&format!("Read one with {read} for its README, instructions, targets, branches, requests and threads."));
        Answer::ok(body, json!({"workspace": host.name, "workspaceId": host.id, "projects": rows}))
    }

    /// `thread.watch`: the first of several threads and teammates to need
    /// attention (finished, blocked, needs_operator, failed or idle), with
    /// every one's status. A thread that has not had its first turn yet
    /// counts as working, and an idle one counts only once it moves
    /// ([Movement]).
    async fn watch(self: &Arc<Self>, client: &AsyncClient, hosts: &[Host], c: &Call, budget: i64) -> Answer {
        let deadline = now_ms() + budget.max(0);
        // `slatectl thread watch a b` gives one string of ids; MCP an array.
        let mut ids: Vec<String> =
            c.strings("ids").iter().chain(&c.strings("id")).flat_map(|s| s.split_whitespace().map(String::from).collect::<Vec<_>>()).collect();
        let mut seen = HashSet::new();
        ids.retain(|i| seen.insert(i.clone()));
        let mates = c.strings("teammates");
        if ids.is_empty() && mates.is_empty() {
            return Answer::error("invalid", "Name the threads to watch (ids) and/or the teammates (teammates).");
        }
        // The caller's own chat with each teammate; refused before anything is read.
        if !mates.is_empty() {
            if let Err(refusal) = chat_for(c, "") {
                return refusal;
            }
        }
        let mut threads: Vec<(Host, String)> = Vec::new();
        for id in &ids {
            match Verbs::by_id(hosts, id) {
                Ok(Some((h, r))) => threads.push((h.clone_light(), text(r, "id"))),
                Ok(None) => {
                    return Answer::error("notFound", format!("No thread with the id \"{id}\" in any open workspace (cs_thread_list shows them)."))
                }
                Err(refusal) => return refusal,
            }
        }
        let mut team: Vec<(String, PathBuf, String)> = Vec::new();
        if !mates.is_empty() {
            let (host, ws) = match self.loop_workspace(hosts, c).await {
                Ok(found) => found,
                Err(refusal) => return refusal,
            };
            let roster = match self.roster(host, &ws).await {
                Ok(r) => r,
                Err(refusal) => return refusal,
            };
            for named in &mates {
                match find_mate(&roster, named, if c.cli { "`slatectl team list`" } else { "cs_team_list" }) {
                    Ok(m) => team.push((text(m, "id"), ws.clone(), text(m, "name"))),
                    Err(refusal) => return refusal,
                }
            }
        }
        let started = now_ms();
        let mut movement = Movement::default();
        loop {
            let mut rows = Vec::new();
            let mut settled = Vec::new();
            for (h, id) in &threads {
                // A read the engine did not answer is no news: the row says so and nothing settles.
                let Some((records, working)) = Verbs::threads_read(client, &h.dir).await else {
                    rows.push(json!({"id": id, "threadStatus": UNREAD, "note": "It could not be read just now."}));
                    continue;
                };
                let Some(r) = records.iter().find(|r| text(r, "id") == *id) else {
                    // Gone since the watch began (each was found before it), which is always news.
                    let gone = json!({"id": id, "threadStatus": "failed", "note": "The thread is gone: it was closed or its workspace was."});
                    settled.push(id.clone());
                    rows.push(gone);
                    continue;
                };
                let now_host = Host { working, ..h.clone_light() };
                let chat = Verbs::chat(client, &h.dir, id, 200).await;
                let facts = Facts::of(&chat);
                let mut row = Verbs::row(&now_host, r, &facts);
                // A first turn on its way is work, for a while.
                if text(&row, "threadStatus") == "idle" && !facts.talked && now_ms() - started < TURN_GRACE_MS {
                    row["threadStatus"] = "working".into();
                }
                if movement.settles(&format!("thread:{id}"), &text(&row, "threadStatus")) {
                    settled.push(id.clone());
                }
                rows.push(row);
            }
            let mut mate_rows = Vec::new();
            for (id, ws, name) in &team {
                // The caller's own chat with it: an outside agent's, or the operator's.
                // Refused above; never the operator's chat in its place.
                let Ok(chat) = chat_for(c, id) else { continue };
                let row = match self.mate_now_async(ws, &chat).await {
                    Ok(now) => {
                        let status = if !now.approvals.is_empty() {
                            "needs_operator"
                        } else if now.working {
                            "working"
                        } else if !now.outside() && now.presence == team::State::NeedsYou {
                            "needs_operator"
                        } else if now.errored.is_some() {
                            "failed"
                        } else {
                            "idle"
                        };
                        let mut row = json!({"id": id, "name": name, "teammateStatus": status});
                        if !now.approvals.is_empty() {
                            row["pending"] = json!(now.approval_lines());
                        }
                        row
                    }
                    // Not read this time: no news, as with a thread.
                    Err(e) => json!({"id": id, "name": name, "teammateStatus": UNREAD, "note": e}),
                };
                if movement.settles(&format!("teammate:{id}"), &text(&row, "teammateStatus")) {
                    settled.push(id.clone());
                }
                mate_rows.push(row);
            }
            let timed_out = now_ms() >= deadline;
            if !settled.is_empty() || timed_out {
                // The settled threads say what their last turn changed.
                let mut shown = Vec::new();
                for row in rows {
                    let id = text(&row, "id");
                    match threads.iter().find(|(_, t)| *t == id) {
                        Some((h, _)) if settled.contains(&id) && row.get("title").is_some() => shown.push(with_changed_files(h, row).await),
                        _ => shown.push(row),
                    }
                }
                let mut body = if timed_out && settled.is_empty() {
                    let again = if c.cli { "`slatectl thread watch` with the same ids" } else { "cs_watch" };
                    format!("Nothing has changed since the watch began; each one stands as below. Call {again} again to keep watching.")
                } else {
                    format!("Needs attention: {}", settled.join(", "))
                };
                for row in &shown {
                    body.push_str(&format!("\n\n{}  {}\n{}", text(row, "id"), text(row, "title"), status_line(row)));
                }
                for row in &mate_rows {
                    let note = row
                        .get("pending")
                        .map(|p| format!(" - {}", p.as_array().into_iter().flatten().filter_map(Value::as_str).collect::<Vec<_>>().join("; ")))
                        .unwrap_or_default();
                    body.push_str(&format!("\n\nTeammate {} ({}): {}{note}", text(row, "name"), text(row, "id"), text(row, "teammateStatus")));
                }
                let waits = shown.iter().any(|r| text(r, "threadStatus") == "needs_operator")
                    || mate_rows.iter().any(|r| text(r, "teammateStatus") == "needs_operator");
                if waits && !c.cli {
                    body.push_str("\n\nWhat waits on the operator is theirs: tell them, and do not answer for them.");
                }
                let data = json!({"changed": settled, "threads": shown, "teammates": mate_rows});
                return Answer::of(if settled.is_empty() { "timeout" } else { "ok" }, body, data);
            }
            tokio::time::sleep(Duration::from_secs(1)).await;
        }
    }
}

/// A row's status when it could not be read this time round: it neither
/// counts as a change nor fixes the first look.
const UNREAD: &str = "unread";

/// What a watch has seen of each thread and teammate. A watch reports
/// change since its first look: whatever each one was then (finished,
/// waiting on the operator, idle after a reply) does not end it, and every
/// answer lists each one's status as it stands, so what already waits is
/// seen in the first answer.
#[derive(Default)]
struct Movement {
    first: HashMap<String, String>,
    moved: HashSet<String>,
}

impl Movement {
    /// Whether [key] at [status] has changed since the watch began, and so
    /// needs attention: it is off the status of its first look, or done
    /// again after being seen working, and is not working now.
    fn settles(&mut self, key: &str, status: &str) -> bool {
        if status == UNREAD {
            return false;
        }
        let first = self.first.entry(key.to_string()).or_insert_with(|| status.to_string());
        if status == "working" || status != first.as_str() {
            self.moved.insert(key.to_string());
        }
        status != "working" && self.moved.contains(key)
    }
}

fn recent_is_empty(d: &Value) -> bool {
    d["recentThreads"].as_array().is_none_or(Vec::is_empty)
}

impl Host {
    /// This workspace without its thread records, for a read that reads
    /// them again.
    pub(super) fn clone_light(&self) -> Host {
        Host {
            dir: self.dir.clone(),
            id: self.id.clone(),
            name: self.name.clone(),
            folders: self.folders.clone(),
            root: self.root.clone(),
            threads: Vec::new(),
            working: self.working.clone(),
        }
    }
}
