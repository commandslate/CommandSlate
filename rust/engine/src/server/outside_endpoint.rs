// The outside MCP endpoint (out2), run here while a client hosts it:
// `hostOutsideAgents` from the operator's main window starts it, and it stops when the last such
// connection closes. A first sign-in asks the operator through the hosts,
// one at a time (`outsideApproval`, answered by `answerOutsideApproval`);
// with no host to ask, the answer is no.

use std::collections::VecDeque;
use std::sync::{Arc, Weak};
use std::time::Duration;

use futures_util::future::BoxFuture;
use serde_json::{json, Map, Value};
use tokio::sync::oneshot;

use super::*;
use crate::outside_mcp::{Approve, Ask, Call as OutsideCall, Caller, Endpoint};

/// The endpoint and the sign-ins waiting on the operator.
#[derive(Default)]
pub(super) struct OutsideHost {
    endpoint: Option<Arc<Endpoint>>,
    /// Oldest first; the first is the one the hosts show.
    asks: VecDeque<Waiting>,
    /// The operator confirms waiting (confirm1), oldest first, shown one at a time.
    confirms: VecDeque<Confirming>,
}

/// An operatorConfirm waiting on the operator.
struct Confirming {
    id: String,
    notice: Value,
    answer: oneshot::Sender<bool>,
}

/// How long a confirm waits before it is a no.
const CONFIRM_WINDOW: Duration = Duration::from_secs(600);

/// Held while the endpoint starts, so two hosts never start two.
pub(super) type StartGate = tokio::sync::Mutex<()>;

struct Waiting {
    id: String,
    ask: Ask,
    answer: oneshot::Sender<Option<&'static str>>,
}

/// Drops a sign-in's prompt when its page stops waiting (the approval
/// window ran out), so the next one shows.
struct Asked {
    engine: Weak<Engine>,
    id: String,
}

impl Drop for Asked {
    fn drop(&mut self) {
        if let Some(engine) = self.engine.upgrade() {
            engine.close_ask(&self.id);
        }
    }
}

fn ask_message(w: &Waiting) -> Value {
    json!({"type": "outsideApproval", "requestId": w.id, "clientName": w.ask.client_name, "callback": w.ask.callback})
}

/// Why a confirm was a no, as an agent passes it on.
pub(super) const SAID_NO: &str = "The operator said no on the card.";
pub(super) const NO_WINDOW: &str = "No CommandSlate window was open to show the card, so it was a no.";
pub(super) const WINDOW_WENT: &str = "The CommandSlate window closed or reconnected before the card was answered, so it was a no.";
pub(super) const NO_ANSWER: &str = "The card went unanswered for ten minutes, so it was a no.";

impl Engine {
    /// `hostOutsideAgents`: this connection hosts the endpoint, which starts
    /// if it is not running. The reply says where it listens, or why not.
    pub(super) async fn host_outside(self: &Arc<Self>, cid: u64, m: &Map<String, Value>, rid: Option<Value>) {
        let open: Vec<String> = m
            .get("workspaceDirs")
            .and_then(Value::as_array)
            .map(|all| all.iter().filter_map(Value::as_str).map(String::from).collect())
            .unwrap_or_default();
        self.keep_automation_spaces(&open);
        {
            let mut st = self.state.locked();
            if let Some(conn) = st.conns.get_mut(&cid) {
                conn.hosts_outside = true;
                conn.outside_open = open;
            }
        }
        let started = {
            let _gate = self.outside_gate.lock().await;
            let running = self.outside.locked().endpoint.clone();
            match running {
                Some(endpoint) => Ok(endpoint),
                None => {
                    let made = Endpoint::start(Path::new(&self.config.data_root), &self.version(), self.outside_approve(), self.outside_call()).await;
                    if let Ok(endpoint) = &made {
                        // The host may have gone while it bound. The check and
                        // the store share the `outside` lock with
                        // `reconcile_outside`, so a host that leaves now is
                        // seen by one of the two.
                        let mut host = self.outside.locked();
                        if self.outside_hosted() {
                            host.endpoint = Some(endpoint.clone());
                        } else {
                            drop(host);
                            endpoint.stop();
                        }
                    }
                    made
                }
            }
        };
        let reply = match &started {
            Ok(endpoint) => json!({"type": "outsideHosted", "endpoint": endpoint.url()}),
            Err(e) => {
                log(format!("the outside MCP endpoint did not start: {e}"));
                json!({"type": "outsideHosted", "endpoint": null, "message": "CommandSlate could not open the outside agents endpoint on this computer."})
            }
        };
        // A prompt that waited for a window shows in this one. Read before the
        // state lock: `outside` is always taken first.
        let (head, confirm) = {
            let host = self.outside.locked();
            (host.asks.front().map(ask_message), host.confirms.front().map(|c| c.notice.clone()))
        };
        let st = self.state.locked();
        self.reply(&st, cid, with_id(msg(reply), &rid));
        if let Some(conn) = st.conns.get(&cid) {
            for notice in [head, confirm].into_iter().flatten() {
                conn.control(notice);
            }
        }
    }

    /// `answerOutsideApproval`: the operator's level for a sign-in, or none.
    pub(super) fn answer_outside(self: &Arc<Self>, cid: u64, m: &Map<String, Value>, rid: Option<Value>) {
        let id = m.get("requestId").and_then(Value::as_str).unwrap_or_default().to_string();
        let level = m.get("level").and_then(Value::as_str).and_then(|l| ["read", "ask", "full"].into_iter().find(|x| *x == l));
        let waiting = {
            let mut host = self.outside.locked();
            host.asks.iter().position(|w| w.id == id).and_then(|at| host.asks.remove(at))
        };
        let st = self.state.locked();
        let Some(waiting) = waiting else {
            return self.reply(&st, cid, coded_error(&rid, ERROR_BAD_REQUEST, "that sign-in is no longer waiting"));
        };
        let _ = waiting.answer.send(level);
        self.reply(&st, cid, ok(&rid));
        drop(st);
        self.after_ask(&id);
    }

    /// `watchOperatorPrompts`: this connection (a paired computer's app) is
    /// shown the hosts' prompts and may answer them; one already waiting is
    /// sent after the reply.
    pub(super) fn watch_prompts(&self, cid: u64, rid: Option<Value>) {
        let (head, confirm) = {
            let host = self.outside.locked();
            (host.asks.front().map(ask_message), host.confirms.front().map(|c| c.notice.clone()))
        };
        let mut st = self.state.locked();
        let mut confirm = confirm;
        if let Some(conn) = st.conns.get_mut(&cid) {
            conn.watches_prompts = true;
            // One that answers confirms (cfm2) was sent the waiting card already.
            if conn.answers_confirms {
                confirm = None;
            }
        }
        self.reply(&st, cid, ok(&rid));
        if let Some(conn) = st.conns.get(&cid) {
            for notice in [head, confirm].into_iter().flatten() {
                conn.control(notice);
            }
        }
    }

    fn outside_hosted(&self) -> bool {
        self.state.locked().conns.values().any(|c| c.hosts_outside)
    }

    /// Whether any app shows the confirm cards: a window that hosts outside
    /// agents, or a paired computer's app that said it answers them (cfm2)
    /// or watches every prompt (prompt1).
    fn confirms_hosted(&self) -> bool {
        self.state.locked().conns.values().any(Conn::shows_confirms)
    }

    /// The confirm card showing now, for an app that has just come to answer them.
    pub(super) fn waiting_confirm(&self) -> Option<Value> {
        self.outside.locked().confirms.front().map(|c| c.notice.clone())
    }

    /// The workspaces the hosts have open: each once, in the order given.
    pub(super) fn outside_open(&self) -> Vec<String> {
        let st = self.state.locked();
        let mut out: Vec<String> = Vec::new();
        let mut hosts: Vec<(&u64, &Conn)> = st.conns.iter().filter(|(_, c)| c.hosts_outside).collect();
        hosts.sort_by_key(|(id, _)| **id);
        for (_, c) in hosts {
            for dir in &c.outside_open {
                if !out.contains(dir) {
                    out.push(dir.clone());
                }
            }
        }
        out
    }

    /// Stops the endpoint once no connection hosts it, refusing any sign-in
    /// still waiting on the operator.
    pub(super) fn reconcile_outside(&self) {
        // Confirms still waiting with no app left to show them are a no: their
        // senders drop. A paired computer's app keeps them open.
        if !self.confirms_hosted() {
            drop(std::mem::take(&mut self.outside.locked().confirms));
        }
        let (endpoint, asks) = {
            let mut host = self.outside.locked();
            if self.outside_hosted() {
                return;
            }
            (host.endpoint.take(), std::mem::take(&mut host.asks))
        };
        // A sign-in needs the endpoint, which needs a host: a watcher still
        // showing one is told it went.
        for gone in &asks {
            self.tell_outside_hosts(json!({"type": "outsideApprovalClosed", "requestId": gone.id}));
        }
        drop(asks);
        if let Some(endpoint) = endpoint {
            endpoint.stop();
            log("the outside MCP endpoint stopped: no window hosts it");
        }
    }

    /// The endpoint gone with the engine.
    pub(super) fn stop_outside(&self) {
        let endpoint = self.outside.locked().endpoint.take();
        if let Some(endpoint) = endpoint {
            endpoint.stop();
        }
    }

    fn outside_approve(self: &Arc<Self>) -> Approve {
        let engine = Arc::downgrade(self);
        Arc::new(move |ask: Ask| -> BoxFuture<'static, Option<&'static str>> {
            let engine = engine.clone();
            Box::pin(async move {
                let rx = engine.upgrade()?.queue_ask(ask)?;
                let (answer, _asked) = rx;
                answer.await.ok().flatten()
            })
        })
    }

    fn outside_call(self: &Arc<Self>) -> OutsideCall {
        let engine = Arc::downgrade(self);
        Arc::new(move |caller: Caller, command: &'static str, args: Map<String, Value>, budget: Duration| {
            let engine = engine.clone();
            Box::pin(async move {
                match engine.upgrade() {
                    Some(engine) => engine.outside_thread(caller, command, args, budget).await,
                    None => crate::cli_host::Answer::error("unavailable", crate::slatectl_catalog::APP_NOT_OPEN),
                }
            }) as BoxFuture<'static, crate::cli_host::Answer>
        })
    }

    /// Queues [ask] for the operator; None when no window is there to ask.
    fn queue_ask(self: &Arc<Self>, ask: Ask) -> Option<(oneshot::Receiver<Option<&'static str>>, Asked)> {
        if !self.outside_hosted() {
            return None;
        }
        let (tx, rx) = oneshot::channel();
        let id = crate::outside_agents::random_id(12);
        let first = {
            let mut host = self.outside.locked();
            host.asks.push_back(Waiting { id: id.clone(), ask, answer: tx });
            (host.asks.len() == 1).then(|| ask_message(&host.asks[0]))
        };
        if let Some(message) = first {
            self.tell_outside_hosts(message);
        }
        Some((rx, Asked { engine: Arc::downgrade(self), id }))
    }

    /// A sign-in's page stopped waiting: its prompt goes, unanswered.
    fn close_ask(&self, id: &str) {
        let removed = {
            let mut host = self.outside.locked();
            host.asks.iter().position(|w| w.id == id).and_then(|at| host.asks.remove(at))
        };
        if removed.is_some() {
            self.after_ask(id);
        }
    }

    /// Tells the hosts [id]'s prompt is done, and shows the next.
    fn after_ask(&self, id: &str) {
        self.tell_outside_hosts(json!({"type": "outsideApprovalClosed", "requestId": id}));
        let next = self.outside.locked().asks.front().map(ask_message);
        if let Some(next) = next {
            self.tell_outside_hosts(next);
        }
    }

    /// Puts [kind] (land, request or release) to the operator as a card in
    /// the hosts' windows and waits for the answer: true only on their yes.
    /// No host, no answer in ten minutes, or the hosts gone is a no.
    pub(super) async fn confirm(self: &Arc<Self>, kind: &str, by: &str, title: &str, detail: &[String]) -> bool {
        self.confirm_why(kind, by, title, detail).await.is_ok()
    }

    /// [confirm], with why it was a no: the words an agent passes on, so the
    /// operator hears whether they said no or never saw the card.
    pub(super) async fn confirm_why(self: &Arc<Self>, kind: &str, by: &str, title: &str, detail: &[String]) -> Result<(), &'static str> {
        if !self.confirms_hosted() {
            log(format!("confirm \"{title}\" is a no: no window hosts the confirm cards"));
            return Err(NO_WINDOW);
        }
        let id = crate::outside_agents::random_id(12);
        let (tx, rx) = oneshot::channel();
        let notice = json!({"type": "operatorConfirm", "requestId": id, "kind": kind, "by": by, "title": title, "detail": detail});
        let first = {
            let mut host = self.outside.locked();
            host.confirms.push_back(Confirming { id: id.clone(), notice, answer: tx });
            (host.confirms.len() == 1).then(|| host.confirms[0].notice.clone())
        };
        if let Some(notice) = first {
            self.tell_confirm_hosts(notice);
        }
        let answer = tokio::time::timeout(CONFIRM_WINDOW, rx).await;
        let why = match answer {
            Ok(Ok(true)) => return Ok(()),
            Ok(Ok(false)) => SAID_NO,
            Ok(Err(_)) => WINDOW_WENT,
            Err(_) => {
                self.close_confirm(&id);
                NO_ANSWER
            }
        };
        log(format!("confirm \"{title}\" is a no: {why}"));
        Err(why)
    }

    /// `answerOperatorConfirm`: the operator's yes or no to a confirm.
    pub(super) fn answer_confirm(self: &Arc<Self>, cid: u64, m: &Map<String, Value>, rid: Option<Value>) {
        let id = m.get("requestId").and_then(Value::as_str).unwrap_or_default().to_string();
        let approve = m.get("approve") == Some(&Value::Bool(true));
        let waiting = {
            let mut host = self.outside.locked();
            host.confirms.iter().position(|w| w.id == id).and_then(|at| host.confirms.remove(at))
        };
        let st = self.state.locked();
        let Some(waiting) = waiting else {
            return self.reply(&st, cid, coded_error(&rid, ERROR_BAD_REQUEST, "that confirm is no longer waiting"));
        };
        let _ = waiting.answer.send(approve);
        self.reply(&st, cid, ok(&rid));
        drop(st);
        self.after_confirm(&id);
    }

    /// A confirm that ran out: its card goes, as a no.
    fn close_confirm(&self, id: &str) {
        let removed = {
            let mut host = self.outside.locked();
            host.confirms.iter().position(|w| w.id == id).and_then(|at| host.confirms.remove(at))
        };
        if removed.is_some() {
            self.after_confirm(id);
        }
    }

    fn after_confirm(&self, id: &str) {
        self.tell_confirm_hosts(json!({"type": "operatorConfirmClosed", "requestId": id}));
        let next = self.outside.locked().confirms.front().map(|c| c.notice.clone());
        if let Some(next) = next {
            self.tell_confirm_hosts(next);
        }
    }

    /// Tells every app that shows the confirm cards, on this computer or a paired one.
    fn tell_confirm_hosts(&self, message: Value) {
        self.tell_prompt_apps(message, Conn::shows_confirms);
    }

    /// ship1: a threadShipped notice, to every app that shows the confirm
    /// cards, as the card it stands in for would have gone.
    pub(super) fn tell_shipped_apps(&self, message: Value) {
        self.tell_prompt_apps(message, Conn::shows_confirms);
    }

    /// Tells the hosts of a sign-in, and every paired app watching them (prompt1).
    fn tell_outside_hosts(&self, message: Value) {
        self.tell_prompt_apps(message, |c| c.hosts_outside || c.watches_prompts);
    }

    /// [message] to each app [shows] picks. A prompt the hosts are told of
    /// says watched while a paired app shows it too, so a host with no window
    /// here leaves it to that app rather than refusing it.
    fn tell_prompt_apps(&self, message: Value, shows: impl Fn(&Conn) -> bool) {
        let st = self.state.locked();
        let prompt = matches!(message.get("type").and_then(Value::as_str), Some("operatorConfirm" | "outsideApproval"));
        let watched = prompt && st.conns.values().any(|c| !c.hosts_outside && shows(c));
        let to_hosts = if watched {
            let mut m = message.clone();
            m["watched"] = Value::Bool(true);
            m
        } else {
            message.clone()
        };
        for conn in st.conns.values().filter(|c| shows(c)) {
            conn.control(if conn.hosts_outside { to_hosts.clone() } else { message.clone() });
        }
    }
}

impl Conn {
    /// Shows the confirm cards: a hosting window, or a paired computer's app (cfm2 or prompt1).
    fn shows_confirms(&self) -> bool {
        self.hosts_outside || self.answers_confirms || self.watches_prompts
    }
}
