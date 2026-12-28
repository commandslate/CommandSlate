// The browser tools for the chats the engine runs (`browser_relay.rs`):
// a browser_* call goes to the client windows as a `browserControl` notice
// and comes back as `browserControlResult`; open_in_browser becomes the
// `previewRequest` notice slatectl browser open sends; browse is answered
// unavailable. While an app window holds the workspace the app answers them
// all, as it does slatectl.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant};

use serde_json::{json, Map, Value};

use super::*;
use crate::browser_relay::{self, ControlRequest, Found, OpenPreview, OpenPreviewAnswer, PaneWatch};

/// Every browser_* action is one round trip through this sweep, so it runs
/// well inside the asker's own 120 ms poll.
const BROWSER_POLL: Duration = Duration::from_millis(60);

const NO_WINDOW_CONTROL: &str = "No CommandSlate window is open, so there is no browser to act on. Ask the operator to open CommandSlate.";
const NO_WINDOW_PREVIEW: &str = "No CommandSlate window is open to show the browser preview.";
const INVALID_URL: &str = "That is not an http(s) URL, or a web page file in this thread's folders, so nothing was opened.";
const OPENED_UNREAD: &str = "Opened in the thread's browser. Its text is not read back here: call browser_read to read the page.";

impl Engine {
    /// Sweeps [target]'s pane for browser requests for as long as session
    /// [sid] runs, beside `serve_pane`'s slower loop.
    pub(super) fn serve_browser(self: &Arc<Self>, given: &str, workspace: &Path, target: &ChatTarget, sid: &str) {
        let (eng, given, workspace) = (self.clone(), given.to_string(), workspace.to_path_buf());
        let (target, sid) = (target.clone(), sid.to_string());
        tokio::spawn(async move {
            let watch = PaneWatch::new(crate::questions::pane_dir(&target));
            loop {
                let running = eng.state.locked().sessions.get(&sid).is_some_and(Session::running);
                let watch = watch.clone();
                let Ok(found) = tokio::task::spawn_blocking(move || watch.sweep(now_ms())).await else {
                    return;
                };
                eng.answer_browser(&given, &workspace, &target, found).await;
                if !running {
                    return;
                }
                tokio::time::sleep(BROWSER_POLL).await;
            }
        });
    }

    async fn answer_browser(self: &Arc<Self>, given: &str, workspace: &Path, target: &ChatTarget, found: Found) {
        let pane = crate::questions::pane_dir(target);
        if let Some(request) = found.control {
            self.relay_browser_control(given, &target.thread_id, &pane, request).await;
        }
        if let Some(request) = found.open_preview {
            self.open_preview(given, workspace, &target.thread_id, &pane, request).await;
        }
        if let Some(request) = found.browse {
            let _ = tokio::task::spawn_blocking(move || browser_relay::write_browse_unavailable(&pane, &request, now_ms())).await;
        }
    }

    /// To every threads watcher, or answered unavailable at once with none.
    /// The apps that answer every request (brw2) are waited on: whichever
    /// shows the thread, here or on a paired computer, answers it.
    pub(super) async fn relay_browser_control(&self, given: &str, thread_id: &str, pane: &Path, request: ControlRequest) {
        let sent = {
            let st = self.state.locked();
            let event = json!({
                "type": "browserControl",
                "workspaceDir": given,
                "threadId": thread_id,
                "request": request.to_wire(),
            });
            let mut sent = false;
            let mut answering = HashSet::new();
            for (id, conn) in st.conns.iter().filter(|(_, c)| c.watches_threads) {
                conn.control(event.clone());
                sent = true;
                if conn.answers_browser {
                    answering.insert(*id);
                }
            }
            if !answering.is_empty() {
                self.browser_waits.locked().wait(&request.request_id, answering, pane);
            }
            sent
        };
        if !sent {
            let (pane, body) = (pane.to_path_buf(), browser_relay::control_unavailable(&request.request_id, NO_WINDOW_CONTROL));
            let _ = tokio::task::spawn_blocking(move || browser_relay::write_control_result(&pane, body, now_ms())).await;
        }
    }

    /// Short of reading the page:
    /// the window only says it opened the tab.
    async fn open_preview(&self, given: &str, workspace: &Path, thread_id: &str, pane: &Path, mut request: OpenPreview) {
        // A page file the agent made, from its thread's own folders, opens as its `file:` URL.
        if browser_relay::names_a_file(&request.url) {
            let roots = self.thread_roots(workspace, thread_id);
            let cwd = roots.first().cloned().unwrap_or_else(|| workspace.to_path_buf());
            if let Ok(url) = browser_relay::page_file_url(&request.url, &cwd, &roots) {
                request.url = url;
            }
        }
        let answer = if !browser_relay::is_page_url(&request.url) && !request.url.starts_with("file:///") {
            OpenPreviewAnswer { status: "invalidUrl", thread_title: None, on_screen: false, message: Some(INVALID_URL) }
        } else {
            let (ws, id) = (workspace.to_path_buf(), thread_id.to_string());
            let title = tokio::task::spawn_blocking(move || thread_title(&ws, &id)).await.ok().flatten();
            let st = self.state.locked();
            let watchers: Vec<_> = st.conns.values().filter(|c| c.watches_threads).collect();
            if watchers.is_empty() {
                OpenPreviewAnswer { status: "unavailable", thread_title: None, on_screen: false, message: Some(NO_WINDOW_PREVIEW) }
            } else {
                let event = json!({
                    "type": "previewRequest",
                    "workspaceDir": given,
                    "threadId": thread_id,
                    "url": request.url,
                    "note": request.note,
                });
                for conn in &watchers {
                    conn.control(event.clone());
                }
                // A window that streams the thread's transcript has it on screen.
                let on_screen = st.conns.values().any(|c| c.thread_watches.contains_key(thread_id));
                OpenPreviewAnswer { status: "opened", thread_title: title, on_screen, message: Some(OPENED_UNREAD) }
            }
        };
        let pane = pane.to_path_buf();
        let _ = tokio::task::spawn_blocking(move || browser_relay::write_open_preview_result(&pane, &request, answer, now_ms())).await;
    }

    /// `browserControlResult`: the window's answer, written where the
    /// asking tool reads it, off the runtime since it may be megabytes.
    pub(super) async fn browser_control_result(self: &Arc<Self>, cid: u64, mut m: Map<String, Value>, rid: Option<Value>) {
        let target = match self.chat_target(&m).await {
            Ok(target) => target,
            Err((code, e)) => {
                let st = self.state.locked();
                return self.reply(&st, cid, coded_error(&rid, code, &e));
            }
        };
        let (pane, result) = (crate::questions::pane_dir(&target), m.remove("result").unwrap_or(Value::Null));
        let body = match browser_relay::control_result_body(result) {
            Ok(body) => body,
            Err(e) => {
                let st = self.state.locked();
                return self.reply(&st, cid, coded_error(&rid, ERROR_BAD_REQUEST, &e));
            }
        };
        // Another app may yet have the real answer: an unavailable one waits for it.
        let Some(body) = self.browser_waits.locked().settle(cid, body) else {
            let st = self.state.locked();
            return self.reply(&st, cid, ok(&rid));
        };
        let written =
            tokio::task::spawn_blocking(move || browser_relay::write_control_result(&pane, body, now_ms()).map_err(|e| (ERROR_CHAT_UNAVAILABLE, e)))
                .await
                .unwrap_or_else(|e| Err((ERROR_CHAT_UNAVAILABLE, e.to_string())));
        let st = self.state.locked();
        match written {
            Ok(()) => self.reply(&st, cid, ok(&rid)),
            Err((code, e)) => self.reply(&st, cid, coded_error(&rid, code, &e)),
        }
    }
}

/// How long an agent's request is remembered once relayed: well past any
/// browser tool's own timeout, so a late answer never overwrites the one given.
const WAIT_KEPT: Duration = Duration::from_secs(15 * 60);

struct BrowserWait {
    /// The apps (connections) that have yet to answer.
    waiting: HashSet<u64>,
    /// The last "unavailable" heard, given when nobody has a real answer.
    unavailable: Option<Map<String, Value>>,
    pane: PathBuf,
    settled: bool,
    at: Instant,
}

/// The agents' browser requests relayed to apps that each answer once
/// (brw2): one app's real answer wins, and unavailable is given only when
/// every one of them said so, or left.
#[derive(Default)]
pub(super) struct BrowserWaits {
    open: HashMap<String, BrowserWait>,
}

impl BrowserWaits {
    pub(super) fn wait(&mut self, request_id: &str, answering: HashSet<u64>, pane: &Path) {
        self.open.retain(|_, w| w.at.elapsed() < WAIT_KEPT);
        let wait = BrowserWait { waiting: answering, unavailable: None, pane: pane.to_path_buf(), settled: false, at: Instant::now() };
        self.open.insert(request_id.to_string(), wait);
    }

    /// [cid]'s answer: the one to write now, or None while another app may
    /// yet answer, or when the request was already answered.
    pub(super) fn settle(&mut self, cid: u64, body: Map<String, Value>) -> Option<Map<String, Value>> {
        let id = body.get("requestId").and_then(Value::as_str).unwrap_or_default();
        let Some(wait) = self.open.get_mut(id) else {
            return Some(body);
        };
        if wait.settled {
            return None;
        }
        wait.waiting.remove(&cid);
        if body.get("status").and_then(Value::as_str) != Some("unavailable") {
            wait.settled = true;
            return Some(body);
        }
        wait.unavailable = Some(body);
        if !wait.waiting.is_empty() {
            return None;
        }
        wait.settled = true;
        wait.unavailable.take()
    }

    /// [cid] left: what it will never answer is settled by the others, or,
    /// with none left to answer, with the unavailable heard (or none open).
    fn gone(&mut self, cid: u64) -> Vec<(PathBuf, Map<String, Value>)> {
        let mut answers = Vec::new();
        for (id, wait) in self.open.iter_mut() {
            if !wait.settled && wait.waiting.remove(&cid) && wait.waiting.is_empty() {
                wait.settled = true;
                let body = wait.unavailable.take().unwrap_or_else(|| browser_relay::control_unavailable(id, NO_WINDOW_CONTROL));
                answers.push((wait.pane.clone(), body));
            }
        }
        answers
    }
}

impl Engine {
    /// An app that answers browser requests left: none waits on it.
    pub(super) fn browser_answerer_gone(&self, cid: u64) {
        let answers = self.browser_waits.locked().gone(cid);
        if answers.is_empty() {
            return;
        }
        tokio::task::spawn_blocking(move || {
            for (pane, body) in answers {
                let _ = browser_relay::write_control_result(&pane, body, now_ms());
            }
        });
    }
}

fn thread_title(workspace: &Path, thread_id: &str) -> Option<String> {
    let record = threads::read_threads(workspace).ok()?.into_iter().find(|r| r.get("id").and_then(Value::as_str) == Some(thread_id))?;
    record.get("title").and_then(Value::as_str).map(String::from)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn answer(id: &str, status: &str) -> Map<String, Value> {
        json!({"requestId": id, "status": status}).as_object().unwrap().clone()
    }

    fn status(body: Option<Map<String, Value>>) -> Option<String> {
        body.and_then(|b| b.get("status").and_then(Value::as_str).map(String::from))
    }

    #[test]
    fn the_app_showing_the_thread_answers_however_the_others_answer() {
        let mut waits = BrowserWaits::default();
        let pane = Path::new("/panes/t-1");
        // This computer's app is not on the thread; the paired one is, and answers after.
        waits.wait("bc-1", HashSet::from([1, 2]), pane);
        assert_eq!(status(waits.settle(1, answer("bc-1", "unavailable"))), None, "the other app may yet have it");
        assert_eq!(status(waits.settle(2, answer("bc-1", "ok"))), Some("ok".into()));
        // One answer only: a late one never overwrites it.
        assert_eq!(status(waits.settle(1, answer("bc-1", "unavailable"))), None);

        // A real answer first is given at once, and the other's is dropped.
        waits.wait("bc-2", HashSet::from([1, 2]), pane);
        assert_eq!(status(waits.settle(2, answer("bc-2", "failed"))), Some("failed".into()));
        assert_eq!(status(waits.settle(1, answer("bc-2", "unavailable"))), None);

        // Every app says unavailable: so is the answer.
        waits.wait("bc-3", HashSet::from([1, 2]), pane);
        assert_eq!(status(waits.settle(1, answer("bc-3", "unavailable"))), None);
        assert_eq!(status(waits.settle(2, answer("bc-3", "unavailable"))), Some("unavailable".into()));

        // An answer to a request nobody waits on (an older app's) is written as before.
        assert_eq!(status(waits.settle(9, answer("bc-old", "ok"))), Some("ok".into()));
    }

    #[test]
    fn an_app_that_leaves_is_not_waited_on() {
        let mut waits = BrowserWaits::default();
        let pane = Path::new("/panes/t-1");
        waits.wait("bc-1", HashSet::from([1, 2]), pane);
        assert_eq!(status(waits.settle(1, answer("bc-1", "unavailable"))), None);
        let given = waits.gone(2);
        assert_eq!(given.len(), 1);
        assert_eq!(given[0].0, pane);
        assert_eq!(given[0].1["status"], "unavailable");
        assert!(waits.gone(1).is_empty(), "settled already");

        // The last app left without a word: unavailable, as with no window at all.
        waits.wait("bc-2", HashSet::from([3]), pane);
        let given = waits.gone(3);
        assert_eq!(given[0].1["requestId"], "bc-2");
        assert!(given[0].1["message"].as_str().is_some_and(|m| m.contains("No CommandSlate window")));
    }
}
