// A thread made outside a window (`slatectl thread start`, an outside
// agent's `cs_*` tools): the sidebars are told it is there once its record is
// written and again once it starts, and one that asked for a first turn gets
// it: the stamp first, then
// the briefing and the kick-off line as the chat's opening turn, which the
// transcript does not keep.

use std::sync::Arc;

use serde_json::{json, Value};

use super::*;

/// Where a thread made outside a window has got to.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PhoneThread {
    /// Its record is written; its worktrees may still be being cut, and it
    /// may yet fail to start.
    Listed,
    /// It started, and whether its first turn goes at once.
    Started { kickoff: bool },
}

impl Engine {
    pub(super) fn phone_thread(self: &Arc<Self>, dir: String, thread_id: String, at: PhoneThread) {
        {
            let st = self.state.locked();
            self.announce_thread(&st, &dir, &thread_id);
        }
        if at == (PhoneThread::Started { kickoff: true }) {
            let eng = self.clone();
            tokio::spawn(async move {
                if let Err(why) = eng.kick_off(&dir, &thread_id).await {
                    log(format!("a phone's thread {thread_id} did not get its first turn: {why}"));
                }
            });
        }
    }

    async fn kick_off(self: &Arc<Self>, dir: &str, thread_id: &str) -> Result<(), String> {
        let root = PathBuf::from(&self.config.data_root);
        let (given, id) = (dir.to_string(), thread_id.to_string());
        let stamped = tokio::task::spawn_blocking(move || stamp_kickoff(&root, &given, &id)).await.map_err(|e| e.to_string())??;
        let Some((workspace, line)) = stamped else { return Ok(()) };
        {
            let st = self.state.locked();
            self.announce_thread(&st, dir, thread_id);
        }
        let mut m = Map::new();
        m.insert("workspaceDir".into(), json!(dir));
        m.insert("threadId".into(), json!(thread_id));
        let target = self.chat_target(&m).await.map_err(|(_, e)| e)?;
        if crate::providers::per_turn(&target.provider) {
            return self.grok_turn(dir, &workspace, &target, "", &line).await;
        }
        let sid = match self.live_chat(&target) {
            Some(sid) => sid,
            None => {
                let sid = self.start_chat(&workspace, &target).await?;
                self.serve_pane(dir, &workspace, &target, &sid);
                sid
            }
        };
        self.queue_or_deliver(&workspace, &target, &sid, "", &line).await
    }
}

/// Stamps thread [thread_id]'s one kick-off as delivered and gives its
/// line, or None when it has none left or an app window runs the workspace.
fn stamp_kickoff(data_root: &Path, dir: &str, thread_id: &str) -> Result<Option<(PathBuf, String)>, String> {
    let workspace = threads::known_workspace(data_root, dir)?;
    let record = threads::read_threads(&workspace)?
        .into_iter()
        .find(|r| r.get("id").and_then(Value::as_str) == Some(thread_id))
        .ok_or_else(|| format!("no thread {thread_id}"))?;
    if record.get("autostartDeliveredAt").is_some_and(|v| !v.is_null()) {
        return Ok(None);
    }
    let Some(line) = kickoff_line(record.get("autostart").and_then(Value::as_str).unwrap_or("off")) else {
        return Ok(None);
    };
    let now = threads::dart_local_now();
    threads::update_thread(&workspace, thread_id, |r| {
        threads::edited(r, |m| {
            m.insert("autostartDeliveredAt".into(), json!(now));
        })
    })
    .map_err(|(_, e)| e)?;
    Ok(Some((workspace, line)))
}

fn kickoff_line(autostart: &str) -> Option<String> {
    match autostart {
        "discuss" => Some(crate::thread_brief::render("director/kickoff_discuss", &[])),
        "auto" => Some(crate::thread_brief::render("director/kickoff_auto", &[])),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_kickoff_line_is_the_prompt_for_its_mode() {
        assert!(kickoff_line("discuss").unwrap().starts_with("Begin now, in DISCUSS mode"));
        assert!(kickoff_line("auto").unwrap().starts_with("Begin now: the thread context"));
        assert_eq!(kickoff_line("off"), None);
    }
}
